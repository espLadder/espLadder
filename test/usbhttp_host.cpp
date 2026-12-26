// Host test for firmware/src/usbhttp.h: the lines, base64, offsets, crc and the answer's header. test/run.js compiles it and
// checks that every line it prints starts with "ok".
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>
#include "usbhttp.h"

static int bad = 0;
static void check(bool c, const char* what) { printf("%s %s\n", c ? "ok" : "FAIL", what); if (!c) bad++; }

static std::string b64(const std::string& s) { char o[1024]; size_t n = uh_b64_enc((const uint8_t*)s.data(), s.size(), o); return std::string(o, n); }
static UhMsg parse(const std::string& l, int* kind = nullptr) { UhMsg m; int k = uh_parse(l.data(), l.size(), m); if (kind) *kind = k; return m; }

// ---- the part of an answer that goes out as lines ----
struct Sink { std::vector<std::string> parts; std::vector<uint32_t> offs; };
static void emit(void* c, uint32_t off, const uint8_t* p, size_t n) { Sink* s = (Sink*)c; s->parts.emplace_back((const char*)p, n); s->offs.push_back(off); }

int main() {
  // crc32 matches the one in package.js: the check value of "123456789", and a split feed
  check(uh_crc(0, (const uint8_t*)"123456789", 9) == 0xCBF43926u, "crc32 of 123456789");
  check(uh_crc(uh_crc(0, (const uint8_t*)"1234", 4), (const uint8_t*)"56789", 5) == 0xCBF43926u, "crc32 can be fed in pieces");
  check(uh_crc(0, (const uint8_t*)"", 0) == 0, "crc32 of nothing is 0");

  // base64
  check(b64("") == "" && b64("f") == "Zg==" && b64("fo") == "Zm8=" && b64("foo") == "Zm9v" && b64("foob") == "Zm9vYg==", "base64 encodes with padding");
  { uint8_t o[16]; check(uh_b64_dec("Zm9vYg==", 8, o, 16) == 4 && !memcmp(o, "foob", 4), "base64 decodes");
    check(uh_b64_dec("Zm9v", 3, o, 16) == -1, "base64 of a bad length is refused");
    check(uh_b64_dec("Zm9*", 4, o, 16) == -1, "base64 with a bad character is refused");
    check(uh_b64_dec("Zg=A", 4, o, 16) == -1 && uh_b64_dec("Zg==Zm9v", 8, o, 16) == -1, "base64 with padding in the wrong place is refused");
    check(uh_b64_dec("Zh==", 4, o, 16) == -1, "base64 with stray bits is refused");
    check(uh_b64_dec("Zm9vYg==", 8, o, 3) == -1, "base64 that does not fit is refused");
    std::vector<uint8_t> all; for (int i = 0; i < 192; i++) all.push_back((uint8_t)(i * 7 + 1));
    char e[400]; size_t en = uh_b64_enc(all.data(), all.size(), e); uint8_t back[192];
    check(uh_b64_dec(e, en, back, 192) == 192 && !memcmp(back, all.data(), 192), "192 bytes go round");
  }

  // lines
  int k;
  UhMsg m = parse("ESPLADDER-HTTP BEGIN 7 POST /api/force?a=1%20b 5 text/plain", &k);
  check(k == UH_L_BEGIN && m.id == 7 && m.post && !strcmp(m.path, "/api/force?a=1%20b") && m.len == 5 && !strcmp(m.type, "text/plain"), "a BEGIN line");
  m = parse("ESPLADDER-HTTP BEGIN 65535 GET /api/info 0 -\r", &k);
  check(k == UH_L_BEGIN && m.id == 65535 && !m.post && m.len == 0 && !strcmp(m.type, "-"), "a GET BEGIN with a CR on it");
  m = parse("ESPLADDER-HTTP BEGIN 3 POST /api/ota 100 multipart/form-data;boundary=xyz", &k);
  check(k == UH_L_BEGIN && !strcmp(m.type, "multipart/form-data;boundary=xyz"), "a multipart type is kept whole");
  parse("ESPLADDER-INFO", &k); check(k == UH_L_OTHER, "other lines are not ours");
  parse("ESPLADDER-HTTP BEGIN 0 GET /a 0 -", &k); check(k == UH_L_BAD, "id 0 is refused");
  parse("ESPLADDER-HTTP BEGIN 65536 GET /a 0 -", &k); check(k == UH_L_BAD, "id 65536 is refused");
  parse("ESPLADDER-HTTP BEGIN 1 PUT /a 0 -", &k); check(k == UH_L_BAD, "only GET and POST");
  parse("ESPLADDER-HTTP BEGIN 1 GET a 0 -", &k); check(k == UH_L_BAD, "the path starts with a slash");
  parse("ESPLADDER-HTTP BEGIN 1 GET /a 4 -", &k); check(k == UH_L_BAD, "a GET with a body is refused");
  parse("ESPLADDER-HTTP BEGIN 1 POST /a 4", &k); check(k == UH_L_BAD, "a BEGIN with no type is refused");
  parse("ESPLADDER-HTTP BEGIN 1 POST /a 4 - extra", &k); check(k == UH_L_BAD, "a BEGIN with more words is refused");
  parse(("ESPLADDER-HTTP BEGIN 1 GET /" + std::string(300, 'a') + " 0 -").c_str(), &k); check(k == UH_L_BAD, "a path that is too long is refused");
  parse("ESPLADDER-HTTP HELLO 1", &k); check(k == UH_L_BAD, "an unknown word is refused");

  // a normal request with a body in three chunks, one repeated, one at the wrong place
  UhReq r; uh_reset(r); UhAct a;
  std::string body(400, 'x'); for (size_t i = 0; i < body.size(); i++) body[i] = (char)('a' + i % 26);
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 9 POST /api/program 400 application/octet-stream"), 1000, a);
  check(a.start && !a.dropOld && a.reply == UH_A_READY && a.id == 9 && r.st == UH_BODY, "BEGIN with a body: ready for it");
  std::string fwd;
  auto data = [&](uint32_t off, size_t n, bool fresh) {
    UhMsg d = parse("ESPLADDER-HTTP DATA 9 " + std::to_string(off) + " " + b64(body.substr(off, n)));
    uh_line(r, d, 2000, a);
    if (a.fwdN) fwd.append((const char*)a.fwd, a.fwdN);
    (void)fresh;
  };
  data(0, 192, true);
  check(a.reply == UH_A_ACK && a.n == 192 && a.fwdN == 192, "first chunk: ACK 192, passed on");
  data(0, 192, false);
  check(a.reply == UH_A_ACK && a.n == 192 && a.fwdN == 0 && fwd.size() == 192, "the same chunk again: ACK 192, not added twice");
  data(192, 192, true);
  check(a.reply == UH_A_ACK && a.n == 384 && fwd.size() == 384 && !a.bodyDone, "second chunk: ACK 384");
  data(0, 100, false);
  check(a.reply == UH_A_ACK && a.n == 384 && fwd.size() == 384, "an old short chunk is acknowledged and not added");
  data(384, 16, true);
  check(a.reply == UH_A_ACK && a.n == 400 && a.bodyDone && r.st == UH_RUN && fwd == body, "last chunk: ACK 400, the whole body went on in order");

  // wrong offset
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 10 POST /api/program 100 -"), 3000, a);
  check(a.dropOld && a.start && r.id == 10 && r.got == 0, "a new BEGIN drops the one before");
  uh_line(r, parse("ESPLADDER-HTTP DATA 10 50 " + b64("abc")), 3100, a);
  check(a.reply == UH_A_ERR && !strcmp(a.err, "order") && r.st == UH_IDLE && a.dropOld, "a chunk past the end of what came: ERR order, request dropped");
  uh_line(r, parse("ESPLADDER-HTTP DATA 10 0 " + b64("abc")), 3200, a);
  check(a.reply == UH_A_ERR && !strcmp(a.err, "order") && !a.dropOld, "a chunk with no request running: ERR order");

  // a chunk for another id leaves the real request alone
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 11 POST /x 10 -"), 4000, a);
  uh_line(r, parse("ESPLADDER-HTTP DATA 12 0 " + b64("abc")), 4001, a);
  check(a.reply == UH_A_ERR && !strcmp(a.err, "order") && r.st == UH_BODY && r.id == 11 && !a.dropOld, "a chunk of another request does not hurt this one");

  // bad base64 and a body that runs over
  { int kk; UhMsg d = parse("ESPLADDER-HTTP DATA 11 0 Zm9*", &kk); check(kk == UH_L_BAD && d.id == 11, "a DATA with bad base64 is a bad line that still names its id");
    uh_line(r, d, 4100, a);
    check(a.reply == UH_A_ERR && !strcmp(a.err, "format") && a.id == 11 && r.st == UH_IDLE && a.dropOld, "bad base64: ERR format, request dropped"); }
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 13 POST /x 4 -"), 5000, a);
  uh_line(r, parse("ESPLADDER-HTTP DATA 13 0 " + b64("abcdef")), 5001, a);
  check(a.reply == UH_A_ERR && !strcmp(a.err, "format") && r.st == UH_IDLE, "more body than said: ERR format");

  // a 0 byte body: no READY, straight to the answer
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 14 POST /api/restart 0 -"), 6000, a);
  check(a.start && a.reply == UH_A_NONE && r.st == UH_RUN, "a POST with 0 bytes: no READY");
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 15 GET /api/info 0 -"), 6001, a);
  check(a.start && a.reply == UH_A_NONE && a.dropOld && r.st == UH_RUN, "a GET: no READY");

  // quiet for 10 s
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 16 POST /x 10 -"), 10000, a);
  check(!uh_tick(r, 19999, a), "quiet for 10 s minus 1 ms: still waiting");
  check(!uh_tick(r, 20000, a), "quiet for exactly 10 s: still waiting");
  check(uh_tick(r, 20001, a) && a.reply == UH_A_ERR && !strcmp(a.err, "timeout") && a.id == 16 && a.dropOld && r.st == UH_IDLE, "quiet for more than 10 s: ERR timeout");
  check(!uh_tick(r, 99999, a), "nothing running: nothing times out");
  uh_line(r, parse("ESPLADDER-HTTP BEGIN 17 POST /x 10 -"), 90000, a);
  uh_line(r, parse("ESPLADDER-HTTP DATA 17 0 " + b64("abc")), 99000, a);
  check(!uh_tick(r, 108000, a), "each chunk starts the 10 s again");

  // the head for the local server
  { char h[600]; uh_line(r, parse("ESPLADDER-HTTP BEGIN 18 POST /api/ota?pw=a%20b 120 multipart/form-data;boundary=xyz"), 0, a);
    size_t n = uh_head(r, h, sizeof h);
    check(n && std::string(h, n) == "POST /api/ota?pw=a%20b HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: multipart/form-data;boundary=xyz\r\nContent-Length: 120\r\n\r\n", "the head of a POST");
    uh_line(r, parse("ESPLADDER-HTTP BEGIN 19 GET /api/state 0 -"), 0, a);
    n = uh_head(r, h, sizeof h);
    check(n && std::string(h, n) == "GET /api/state HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n", "the head of a GET");
    uh_line(r, parse("ESPLADDER-HTTP BEGIN 20 POST /api/restart 0 -"), 0, a);
    n = uh_head(r, h, sizeof h);
    check(n && std::string(h, n) == "POST /api/restart HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n", "a POST with no body says Content-Length 0");
    check(uh_head(r, h, 20) == 0, "a head that does not fit says so"); }

  // lines out
  { char o[UH_OUT_MAX];
    check(std::string(o, uh_l_ready(5, o)) == "ESPLADDER-HTTP READY 5\n", "READY line");
    check(std::string(o, uh_l_ack(5, 192, o)) == "ESPLADDER-HTTP ACK 5 192\n", "ACK line");
    check(std::string(o, uh_l_err(5, "busy", o)) == "ESPLADDER-HTTP ERR 5 busy\n", "ERR line");
    check(std::string(o, uh_l_res(5, 200, "application/json", o)) == "ESPLADDER-HTTP RES 5 200 application/json\n", "RES line");
    check(std::string(o, uh_l_res(5, 204, "", o)) == "ESPLADDER-HTTP RES 5 204 -\n", "RES line with no type");
    check(std::string(o, uh_l_done(5, 3, 0x1234abcd, o)) == "ESPLADDER-HTTP DONE 5 3 1234abcd\n", "DONE line");
    check(std::string(o, uh_l_done(5, 0, 0, o)) == "ESPLADDER-HTTP DONE 5 0 00000000\n", "DONE line of nothing has 8 digits");
    std::string full(UH_PART_MAX, '\xff');
    size_t n = uh_l_part(65535, 4294967295u, (const uint8_t*)full.data(), full.size(), o);
    check(n < UH_OUT_MAX && o[n - 1] == '\n' && o[n - 2] != '\n', "the longest PART line fits and ends in one end of line"); }

  // the answer's header, split over reads in every possible place
  { std::string ans = "HTTP/1.0 200 OK\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\ncontent-type:  application/json; charset=utf-8 \r\nConnection: close\r\n\r\n{\"ok\":true}";
    for (size_t cut = 1; cut < ans.size(); cut++) {
      UhResp s; uh_resp_reset(s); std::string got; const uint8_t* b; size_t bn; int heads = 0, bad2 = 0;
      for (int part = 0; part < 2; part++) {
        std::string piece = part ? ans.substr(cut) : ans.substr(0, cut);
        int q = uh_resp_feed(s, (const uint8_t*)piece.data(), piece.size(), &b, &bn);
        if (q == UH_R_HEAD) { heads++; got.append((const char*)b, bn); }
        else if (q == UH_R_BODY) got.append((const char*)b, bn);
        else if (q == UH_R_BAD) bad2++;
      }
      if (heads != 1 || bad2 || got != "{\"ok\":true}" || s.status != 200 || strcmp(s.type, "application/json;charset=utf-8")) { check(false, ("header split at " + std::to_string(cut)).c_str()); break; }
      if (cut == ans.size() - 1) check(true, "the header split at every place gives the same answer");
    }
    // one byte at a time
    UhResp s; uh_resp_reset(s); const uint8_t* b; size_t bn; std::string got; int heads = 0;
    for (char c : ans) { int q = uh_resp_feed(s, (const uint8_t*)&c, 1, &b, &bn); if (q == UH_R_HEAD) { heads++; got.append((const char*)b, bn); } else if (q == UH_R_BODY) got.append((const char*)b, bn); }
    check(heads == 1 && got == "{\"ok\":true}" && s.status == 200, "the header one byte at a time");
    // Content-Length is read, so a handler that waits before it returns (a restart) does not hold the answer back
    UhResp sl; uh_resp_reset(sl); std::string wl = "HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 42\r\n\r\n";
    check(uh_resp_feed(sl, (const uint8_t*)wl.data(), wl.size(), &b, &bn) == UH_R_HEAD && sl.hasLen && sl.len == 42, "Content-Length is read");
    UhResp sm; uh_resp_reset(sm); std::string wm = "HTTP/1.0 200 OK\r\nContent-Length: 4x\r\n\r\n";
    check(uh_resp_feed(sm, (const uint8_t*)wm.data(), wm.size(), &b, &bn) == UH_R_HEAD && !sm.hasLen, "a Content-Length that is not a number is ignored");
    check(!s.hasLen, "no Content-Length: the answer ends when the socket closes");
    // no content type
    UhResp s2; uh_resp_reset(s2); std::string nt = "HTTP/1.0 204 No Content\r\nConnection: close\r\n\r\n";
    check(uh_resp_feed(s2, (const uint8_t*)nt.data(), nt.size(), &b, &bn) == UH_R_HEAD && bn == 0 && s2.status == 204 && !strcmp(s2.type, "-"), "no content type gives -");
    // not an answer, and a header that is too long
    UhResp s3; uh_resp_reset(s3); std::string junk = "SSH-2.0-nope\r\n\r\n";
    check(uh_resp_feed(s3, (const uint8_t*)junk.data(), junk.size(), &b, &bn) == UH_R_BAD, "something that is not HTTP is refused");
    UhResp s4; uh_resp_reset(s4); std::string longh = "HTTP/1.0 200 OK\r\nX: " + std::string(2000, 'a');
    check(uh_resp_feed(s4, (const uint8_t*)longh.data(), longh.size(), &b, &bn) == UH_R_BAD, "a header that is too long is refused");
    // a body with binary bytes, both header and body at once
    std::string bin = "HTTP/1.0 200 OK\r\nContent-Type: application/octet-stream\r\n\r\n"; bin += std::string("\r\n\r\n\0\xff", 6);
    UhResp s5; uh_resp_reset(s5);
    check(uh_resp_feed(s5, (const uint8_t*)bin.data(), bin.size(), &b, &bn) == UH_R_HEAD && bn == 6 && !memcmp(b, "\r\n\r\n\0\xff", 6), "a body that holds an end of header is left whole"); }

  // the body going back as parts, with the crc of the whole
  { Sink s; UhBody bd; uh_body_reset(bd);
    std::string all(1000, 0); for (size_t i = 0; i < all.size(); i++) all[i] = (char)(i * 31 + 7);
    size_t pos = 0, sizes[] = {1, 383, 1, 200, 415};
    for (size_t z : sizes) { uh_body_add(bd, (const uint8_t*)all.data() + pos, z, emit, &s); pos += z; }
    uh_body_flush(bd, emit, &s);
    std::string joined; bool offsOk = true; uint32_t o = 0;
    for (size_t i = 0; i < s.parts.size(); i++) { joined += s.parts[i]; offsOk = offsOk && s.offs[i] == o; o += (uint32_t)s.parts[i].size(); }
    check(joined == all && offsOk && s.parts.size() == 3 && s.parts[0].size() == 384 && s.parts[2].size() == 232, "the body leaves as parts of 384 with their offsets");
    check(bd.total == 1000 && bd.crc == uh_crc(0, (const uint8_t*)all.data(), all.size()), "the total and the crc cover the whole body");
    Sink e; UhBody b0; uh_body_reset(b0); uh_body_flush(b0, emit, &e);
    check(e.parts.empty() && b0.total == 0 && b0.crc == 0, "an empty answer has no parts, total 0 and crc 0"); }

  printf("%s\n", bad ? "SOME FAILED" : "ALL OK");
  return bad ? 1 : 0;
}
