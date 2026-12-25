// Host test for firmware/src/sparkplug_core.h. Prints "sparkplug ok" or "FAIL ..." lines.
// The golden hex strings come from an independent implementation: the official sparkplug_b.proto compiled with protoc and
// serialised with the Google protobuf library (see verify/gen_golden.py in the delivery notes). They are not produced by this code.
#include "sparkplug_core.h"
#include <stdio.h>
#include <vector>
#include <string>
static int fails = 0;
#define CHECK(c) do { if (!(c)) { printf("FAIL %s line %d\n", #c, __LINE__); fails++; } } while (0)

static const struct { const char* k; const char* hex; } GOLD[] = {
  {"NBIRTH", "08fbd095ffbc3112120a05626453657118fbd095ffbc312008580512210a144e6f646520436f6e74726f6c2f5265626972746818fbd095ffbc31200b700012100a0352756e18fbd095ffbc31200b700112140a0454656d7018fbd095ffbc312009650000ac4112140a03436e7418fbd095ffbc31200350d6ffffff0f12160a0957726974654f6e6c7918fbd095ffbc312003504d12190a096162732f4c6576656c18fbd095ffbc31200965000000001800"},
  {"NBIRTH_NOTS", "120b0a05626453657120085805121a0a144e6f646520436f6e74726f6c2f52656269727468200b700012090a0352756e200b7001120d0a0454656d702009650000ac41120d0a03436e74200350d6ffffff0f120f0a0957726974654f6e6c792003504d12120a096162732f4c6576656c200965000000001800"},
  {"NDATA", "08add195ffbc3112120a0454656d7018add195ffbc31650000b24112120a03436e7418add195ffbc3150ffffffff07120e0a0352756e18add195ffbc3170001801"},
  {"DBIRTH", "08fbd095ffbc3112100a0352756e18fbd095ffbc31200b700112140a0454656d7018fbd095ffbc312009650000ac4112140a03436e7418fbd095ffbc31200350d6ffffff0f12160a0957726974654f6e6c7918fbd095ffbc312003504d12190a096162732f4c6576656c18fbd095ffbc31200965000000001801"},
  {"DDEATH", "08fbd095ffbc311807"},
  {"NCMD_REBIRTH", "08fbd095ffbc3112210a144e6f646520436f6e74726f6c2f5265626972746818fbd095ffbc31200b7001"},
  {"NCMD_WRITE", "08fbd095ffbc3112140a0454656d7018fbd095ffbc312009650000f441120d0a03436e74200350f9ffffff0f12090a0352756e200b700112100a0344626c200a690000000000000440120e0a034c6e6720045894b4e4f4cb03120e0a03537472200c7a0568656c6c6f1863"},
  {"NDEATH_0", "120b0a05626453657120085800"},
  {"NDEATH_1", "120b0a05626453657120085801"},
  {"NDEATH_127", "120b0a0562645365712008587f"},
  {"NDEATH_128", "120c0a0562645365712008588001"},
  {"NDEATH_255", "120c0a056264536571200858ff01"}
};
static std::string gold(const char* k) { for (auto& g : GOLD) if (!strcmp(g.k, k)) return g.hex; printf("FAIL no golden %s\n", k); fails++; return ""; }
static std::string hex(const uint8_t* p, size_t n) { std::string s; char b[3]; for (size_t i = 0; i < n; i++) { snprintf(b, 3, "%02x", p[i]); s += b; } return s; }
static std::vector<uint8_t> unhex(const std::string& s) { std::vector<uint8_t> v; for (size_t i = 0; i + 1 < s.size(); i += 2) v.push_back((uint8_t)strtol(s.substr(i, 2).c_str(), nullptr, 16)); return v; }

// encodes with all three writer modes and checks they agree; returns the hex
static std::string enc(uint64_t ts, int seq, SpSource src, void* ctx) {
  uint8_t buf[8192];
  int n = sp_encode_buf(buf, sizeof buf, ts, seq, src, ctx);
  CHECK(n > 0);
  CHECK((size_t)n == sp_payload_size(ts, seq, src, ctx));
  for (size_t chunk : { (size_t)1, (size_t)7, (size_t)128 }) {  // streamed in small chunks gives the same bytes
    std::vector<uint8_t> out;
    uint8_t cb[128];
    struct S { static bool sink(void* c, const uint8_t* p, size_t k) { ((std::vector<uint8_t>*)c)->insert(((std::vector<uint8_t>*)c)->end(), p, p + k); return true; } };
    SpW w = sp_w_chunks(cb, chunk, S::sink, &out);
    sp_encode_payload(w, ts, seq, src, ctx);
    CHECK(sp_w_end(w));
    CHECK(out.size() == (size_t)n && w.total == (size_t)n && !memcmp(out.data(), buf, (size_t)n));
  }
  return hex(buf, (size_t)n);
}

struct Got { int n; SpIn m[16]; };
static void collect(void* c, const SpIn& m) { Got* g = (Got*)c; if (g->n < 16) g->m[g->n] = m; g->n++; }

// Modes used by test/run.js: "--dump" prints payload hex for the Node side to decode independently, "--valid" answers sp_valid_id and
// sp_valid_host for hex encoded lines on stdin (so the editor and firmware rules can be compared on the same strings).
static int modeDump() {
  MqttEntry map[4]; mqtt_parse_map("0 b 3 Run\n1 f 1 Temp\n2 i 1 Cnt\n3 i 2 WriteOnly\n", map, 4, 1024);
  int32_t v[4] = { 1, mqtt_asI(-12.5f), -42, 9 };
  uint8_t sel[4] = { 0, 1, 1, 1 };
  const uint64_t TS = 1700000000123ULL;
  SpCtx nb = { map, 4, v, nullptr, TS, true, 7, true , nullptr, nullptr, nullptr, true}, nd = { map, 4, v, sel, TS + 5, false, -1, false , nullptr, nullptr, nullptr, false}, db = { map, 4, v, nullptr, TS, true, -1, false , nullptr, nullptr, nullptr, true};
  uint8_t b[512];
  struct { const char* k; SpCtx* x; uint64_t ts; int seq; } L[] = { { "NBIRTH", &nb, TS, 0 }, { "NDATA", &nd, TS + 5, 255 }, { "DBIRTH", &db, TS, 1 } };
  for (auto& l : L) { int n = sp_encode_buf(b, sizeof b, l.ts, l.seq, sp_src, l.x); printf("%s %s\n", l.k, hex(b, (size_t)n).c_str()); }
  for (int bd : { 0, 200 }) { int n = sp_build_will(b, sizeof b, (uint8_t)bd); printf("NDEATH%d %s\n", bd, hex(b, (size_t)n).c_str()); }
  return 0;
}
static int modeValid() {
  char line[512];
  while (fgets(line, sizeof line, stdin)) {
    std::string h(line); while (!h.empty() && (h.back() == '\n' || h.back() == '\r')) h.pop_back();
    std::vector<uint8_t> v = unhex(h); std::string s(v.begin(), v.end());
    printf("%d %d\n", sp_valid_id(s.c_str()) && strlen(s.c_str()) == s.size() ? 1 : 0, sp_valid_host(s.c_str()) && strlen(s.c_str()) == s.size() ? 1 : 0);
  }
  return 0;
}

int main(int argc, char** argv) {
  if (argc > 1 && !strcmp(argv[1], "--dump")) return modeDump();
  if (argc > 1 && !strcmp(argv[1], "--valid")) return modeValid();
  MqttEntry map[8];
  int nm = mqtt_parse_map("0 b 3 Run\n1 f 3 Temp\n2 i 1 Cnt\n3 i 2 WriteOnly\n4 f 1 /abs/Level\n", map, 8, 1024);
  CHECK(nm == 5);
  const uint64_t TS = 1700000000123ULL;
  int32_t v0[5] = { 1, mqtt_asI(21.5f), -42, 77, mqtt_asI(0.0f) };

  // ---- encoder against the independent implementation ----
  SpCtx nb = { map, nm, v0, nullptr, TS, true, 5, true , nullptr, nullptr, nullptr, true};
  CHECK(enc(TS, 0, sp_src, &nb) == gold("NBIRTH"));       // subscribe-only tags included in births, a leading '/' is dropped
  SpCtx nb2 = { map, nm, v0, nullptr, 0, true, 5, true , nullptr, nullptr, nullptr, true};
  CHECK(enc(0, 0, sp_src, &nb2) == gold("NBIRTH_NOTS"));   // no clock: no timestamps at all
  int32_t v1[5] = { 0, mqtt_asI(22.25f), INT32_MAX, 77, 0 };
  uint8_t sel[5] = { 1, 1, 1, 1, 0 };
  SpCtx nd = { map, nm, v1, sel, TS + 50, false, -1, false , nullptr, nullptr, nullptr, false};  // changed tags only (here all publish tags), no datatype
  CHECK(enc(TS + 50, 1, sp_src, &nd).size() > 20);
  // the metrics follow the map order, so build the golden's order (Temp, Cnt, Run) with its own map
  {
    MqttEntry m2[3]; mqtt_parse_map("1 f 1 Temp\n2 i 1 Cnt\n0 b 1 Run\n", m2, 3, 1024);
    int32_t v[3] = { mqtt_asI(22.25f), INT32_MAX, 0 };
    SpCtx x = { m2, 3, v, nullptr, TS + 50, false, -1, false , nullptr, nullptr, nullptr, false};
    CHECK(enc(TS + 50, 1, sp_src, &x) == gold("NDATA"));
  }
  SpCtx db = { map, nm, v0, nullptr, TS, true, -1, false , nullptr, nullptr, nullptr, true};
  CHECK(enc(TS, 1, sp_src, &db) == gold("DBIRTH"));
  SpCtx none = { map, 0, v0, nullptr, 0, true, -1, false , nullptr, nullptr, nullptr, false};
  CHECK(enc(TS, 7, sp_src, &none) == gold("DDEATH"));
  {  // negative Int32 is the uint32 two's complement: a 5 byte varint
    MqttEntry m1[1]; mqtt_parse_map("0 i 1 N\n", m1, 1, 8);
    int32_t v[1] = { INT32_MIN };
    SpCtx x = { m1, 1, v, nullptr, 0, false, -1, false , nullptr, nullptr, nullptr, false};
    CHECK(enc(0, -1, sp_src, &x) == "12" "09" "0a014e" "50" "8080808008");
  }

  // ---- the will (NDEATH) ----
  for (int bd = 0; bd < 256; bd++) {
    uint8_t w[32], wc[32];
    int n = sp_build_will(w, sizeof w, (uint8_t)bd);
    CHECK(n == (bd < 128 ? 13 : 14));
    int zeros = 0; for (int i = 0; i < n; i++) if (!w[i]) zeros++;
    CHECK(zeros == (bd == 0 ? 1 : 0));                       // the claim: only bdSeq 0 has a zero byte, and it is the last byte
    if (bd == 0) CHECK(w[n - 1] == 0);
    CHECK(!bd == (sp_no_zero(w, (size_t)n) == false));
    CHECK(sp_will_placeholder(w, (size_t)n, wc) == zeros && sp_no_zero(wc, (size_t)n));
    size_t cl = 0; while (cl < (size_t)n && wc[cl]) cl++;    // what strlen would see
    CHECK(cl == (size_t)n);
    if (bd == 0) { CHECK(strlen((const char*)w) == 12); }    // without the fix the will would lose its last byte
    // the same value is what the NBIRTH carries
    SpCtx b = { nullptr, 0, nullptr, nullptr, TS, true, bd, true , nullptr, nullptr, nullptr, false};
    uint8_t nbuf[128];
    int bn = sp_encode_buf(nbuf, sizeof nbuf, TS, 0, sp_src, &b);
    Got gw, gb; memset(&gw, 0, sizeof gw); memset(&gb, 0, sizeof gb);
    CHECK(sp_decode(w, (size_t)n, collect, &gw) && sp_decode(nbuf, (size_t)bn, collect, &gb));
    CHECK(gw.n == 1 && gb.n == 2 && !strcmp(gw.m[0].name, "bdSeq") && !strcmp(gb.m[0].name, "bdSeq") && gw.m[0].u == (uint64_t)bd && gb.m[0].u == (uint64_t)bd && gw.m[0].vk == SP_V_LONG);
    CHECK(gw.m[0].dt == SP_DT_UINT64 && gb.m[0].dt == SP_DT_UINT64);
    if (bd == 0 || bd == 1 || bd == 127 || bd == 128 || bd == 255) { char k[24]; snprintf(k, sizeof k, "NDEATH_%d", bd); CHECK(hex(w, (size_t)n) == gold(k)); }
  }
  {  // patching a CONNECT packet written the way PubSubClient writes it (strlen based, so it sees the placeholder)
    uint8_t w[32], wc[32];
    int n = sp_build_will(w, sizeof w, 0);
    sp_will_placeholder(w, (size_t)n, wc);
    const char* topic = "spBv1.0/g/NDEATH/n1"; const char* cid = "espLadder-aabbcc"; const char* user = "u"; const char* pass = "p";
    std::vector<uint8_t> pk;
    auto str = [&](const uint8_t* s, size_t k) { pk.push_back((uint8_t)(k >> 8)); pk.push_back((uint8_t)k); pk.insert(pk.end(), s, s + k); };
    const uint8_t hdr[] = { 0x00, 0x04, 'M', 'Q', 'T', 'T', 0x04, (uint8_t)(0x80 | 0x40 | 0x04 | (1 << 3) | 0x02), 0x00, 0x0f };
    pk.insert(pk.end(), hdr, hdr + sizeof hdr);
    str((const uint8_t*)cid, strlen(cid)); str((const uint8_t*)topic, strlen(topic)); str(wc, (size_t)n); str((const uint8_t*)user, 1); str((const uint8_t*)pass, 1);
    std::vector<uint8_t> full; full.push_back(0x10); full.push_back((uint8_t)pk.size()); full.insert(full.end(), pk.begin(), pk.end());
    int off = sp_find_will(full.data(), full.size(), topic, wc, (size_t)n);
    CHECK(off > 0);
    if (off > 0) {
      CHECK(full[(size_t)off - 2] == 0 && full[(size_t)off - 1] == 13);   // length prefix of the will
      memcpy(full.data() + off, w, (size_t)n);                               // what the Client wrapper does
      CHECK(full[(size_t)off + 12] == 0 && !memcmp(full.data() + off, w, (size_t)n));
      CHECK(full[(size_t)off + 13] == 0 && full[(size_t)off + 14] == 1 && full[(size_t)off + 15] == 'u');  // the user name after it is untouched
    }
    CHECK(sp_find_will(full.data(), full.size(), "spBv1.0/g/NDEATH/n2", wc, (size_t)n) < 0);
    CHECK(sp_find_will(full.data(), full.size(), topic, wc, (size_t)n - 1) < 0);
  }

  // ---- overflow safety ----
  {
    uint8_t big[256]; int full = sp_encode_buf(big, sizeof big, TS, 0, sp_src, &nb);
    CHECK(full > 100);
    for (int cap = 0; cap < full; cap++) {
      uint8_t g[256]; memset(g, 0xA5, sizeof g);
      int r = sp_encode_buf(g, (size_t)cap, TS, 0, sp_src, &nb);
      CHECK(r == -1);
      for (size_t i = (size_t)cap; i < sizeof g; i++) if (g[i] != 0xA5) { CHECK(!"wrote past the end"); break; }
    }
    uint8_t g[256]; memset(g, 0xA5, sizeof g);
    CHECK(sp_encode_buf(g, (size_t)full, TS, 0, sp_src, &nb) == full && g[full] == 0xA5);
    uint8_t w[8]; CHECK(sp_build_will(w, 8, 3) == -1);
    // a failing sink is reported
    struct F { static bool sink(void*, const uint8_t*, size_t) { return false; } };
    uint8_t cb[16]; SpW wr = sp_w_chunks(cb, sizeof cb, F::sink, nullptr);
    sp_encode_payload(wr, TS, 0, sp_src, &nb);
    CHECK(!sp_w_end(wr));
  }

  // ---- 64 tags: size and streaming ----
  {
    MqttEntry big[64]; int32_t vals[64]; char txt[4096]; int l = 0;
    for (int i = 0; i < 64; i++) l += snprintf(txt + l, sizeof txt - (size_t)l, "%d %c 3 Area%d/Equipment%d/Value_%d_abcdefghijklmnopqrstuvwxyz0123\n", i, "bif"[i % 3], i / 8, i % 8, i);
    CHECK(mqtt_parse_map(txt, big, 64, 1024) == 64);
    for (int i = 0; i < 64; i++) vals[i] = i % 3 == 2 ? mqtt_asI(1.5f * (float)i) : -i * 1000;
    SpCtx x = { big, 64, vals, nullptr, TS, true, 9, true , nullptr, nullptr, nullptr, false};
    size_t n = sp_payload_size(TS, 0, sp_src, &x);
    printf("64 tag NBIRTH is %zu bytes\n", n);
    CHECK(n > 3000 && n < 6000);
    enc(TS, 0, sp_src, &x);
    Got g; memset(&g, 0, sizeof g);
    uint8_t* b = (uint8_t*)malloc(n + 8);
    CHECK(sp_encode_buf(b, n, TS, 0, sp_src, &x) == (int)n);
    CHECK(sp_decode(b, n, collect, &g) && g.n == 66);
    free(b);
  }

  // ---- decoder ----
  {
    auto p = unhex(gold("NCMD_REBIRTH"));
    Got g; memset(&g, 0, sizeof g);
    CHECK(sp_decode(p.data(), p.size(), collect, &g) && g.n == 1);
    double d;
    CHECK(!strcmp(g.m[0].name, SP_REBIRTH_NAME) && g.m[0].vk == SP_V_BOOL && sp_in_number(g.m[0], &d) && d == 1);
  }
  {
    auto p = unhex(gold("NCMD_WRITE"));
    Got g; memset(&g, 0, sizeof g);
    CHECK(sp_decode(p.data(), p.size(), collect, &g) && g.n == 6);   // the stray seq field is skipped
    double d; int32_t raw;
    CHECK(!strcmp(g.m[0].name, "Temp") && sp_in_number(g.m[0], &d) && d == 30.5 && sp_num_to_raw(d, 'f', &raw) && mqtt_asF(raw) == 30.5f);
    CHECK(!strcmp(g.m[1].name, "Cnt") && g.m[1].dt == SP_DT_INT32 && sp_in_number(g.m[1], &d) && d == -7 && sp_num_to_raw(d, 'i', &raw) && raw == -7);
    CHECK(sp_in_number(g.m[1], &d) && sp_num_to_raw(d, 'b', &raw) && raw == 1);
    CHECK(!strcmp(g.m[2].name, "Run") && sp_in_number(g.m[2], &d) && d == 1 && sp_num_to_raw(d, 'i', &raw) && raw == 1);
    CHECK(!strcmp(g.m[3].name, "Dbl") && g.m[3].vk == SP_V_DOUBLE && sp_in_number(g.m[3], &d) && d == 2.5);
    CHECK(!strcmp(g.m[4].name, "Lng") && g.m[4].vk == SP_V_LONG && sp_in_number(g.m[4], &d) && d == 123456789012.0 && sp_num_to_raw(d, 'i', &raw) && raw == INT32_MAX);
    CHECK(!strcmp(g.m[5].name, "Str") && g.m[5].vk == SP_V_OTHER && !sp_in_number(g.m[5], &d));
    // every shorter prefix is either rejected or gives fewer metrics, and never reads past the end (the sanitizer run checks the reads)
    for (size_t k = 0; k < p.size(); k++) { std::vector<uint8_t> q(p.begin(), p.begin() + (long)k); Got h; memset(&h, 0, sizeof h); bool r = sp_decode(q.data(), q.size(), collect, &h); CHECK(h.n <= 6); (void)r; }
  }
  {  // alias only metric, unsigned types, null, name too long, groups, over long varint
    const uint8_t a[] = { 0x12, 0x0a, 0x10, 0x05, 0x20, 0x07, 0x50, 0xff, 0xff, 0xff, 0xff, 0x0f };  // alias 5, UInt32, int_value 0xffffffff
    Got g; memset(&g, 0, sizeof g); double d;
    CHECK(sp_decode(a, sizeof a, collect, &g) && g.n == 1 && g.m[0].hasAlias && g.m[0].alias == 5 && !g.m[0].name[0] && sp_in_number(g.m[0], &d) && d == 4294967295.0);
    std::string longname(70, 'x'); std::vector<uint8_t> p = { 0x12, 0x00, 0x0a, 70 }; p.insert(p.end(), longname.begin(), longname.end()); p[1] = (uint8_t)(p.size() - 2);
    memset(&g, 0, sizeof g); CHECK(sp_decode(p.data(), p.size(), collect, &g) && g.n == 1 && g.m[0].hasName && !g.m[0].name[0]);
    const uint8_t nul[] = { 0x12, 0x04, 0x38, 0x01, 0x70, 0x01 };  // is_null true
    memset(&g, 0, sizeof g); CHECK(sp_decode(nul, sizeof nul, collect, &g) && g.n == 1 && !sp_in_number(g.m[0], &d));
    const uint8_t grp[] = { 0x0b };  // start group: unsupported wire type
    memset(&g, 0, sizeof g); CHECK(!sp_decode(grp, sizeof grp, collect, &g));
    const uint8_t lv[] = { 0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01 };  // 12 byte varint
    memset(&g, 0, sizeof g); CHECK(!sp_decode(lv, sizeof lv, collect, &g));
    const uint8_t bl[] = { 0x12, 0x50, 0x0a };  // metric longer than the payload
    memset(&g, 0, sizeof g); CHECK(!sp_decode(bl, sizeof bl, collect, &g));
    // a signed Int64 sent as long_value
    const uint8_t neg[] = { 0x12, 0x0e, 0x0a, 0x01, 0x4e, 0x58, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01 };
    memset(&g, 0, sizeof g); CHECK(sp_decode(neg, sizeof neg, collect, &g) && sp_in_number(g.m[0], &d) && d == -1);
    // deterministic garbage: must not crash or read out of bounds (run under the sanitizers in the delivery notes)
    uint32_t s = 12345;
    for (int it = 0; it < 20000; it++) {
      uint8_t* b = (uint8_t*)malloc(64); size_t n = (s >> 8) % 64; 
      for (size_t i = 0; i < n; i++) { s = s * 1664525u + 1013904223u; b[i] = (uint8_t)(s >> 24); if ((s & 7) == 0 && i + 2 < n) { b[i] = 0x12; b[i + 1] = (uint8_t)(n - i - 2); } }
      Got h; memset(&h, 0, sizeof h); sp_decode(b, n, collect, &h);
      free(b);
    }
  }

  // ---- counters ----
  {
    uint8_t seq; sp_seq_birth(&seq);
    CHECK(sp_seq_take(&seq) == 0 && sp_seq_take(&seq) == 1);
    bool okw = true; uint8_t prev = 1;
    for (int i = 0; i < 600; i++) { uint8_t c = sp_seq_take(&seq); if (c != (uint8_t)(prev + 1)) okw = false; prev = c; }
    CHECK(okw);
    sp_seq_birth(&seq); uint8_t last = 0; int wraps = 0;
    for (int i = 0; i < 1024; i++) { uint8_t c = sp_seq_take(&seq); if (i && c == 0) { CHECK(last == 255); wraps++; } if (i == 255) CHECK(c == 255); last = c; }
    CHECK(wraps == 3);
    uint16_t bd = 0; CHECK(sp_bd_take(&bd) == 0 && sp_bd_take(&bd) == 1);
    bd = 255; CHECK(sp_bd_take(&bd) == 255 && sp_bd_take(&bd) == 0 && sp_bd_take(&bd) == 1);
  }

  // ---- topics, names, validation, timing ----
  {
    char t[64];
    CHECK(sp_topic(t, sizeof t, "Plant 1", "NBIRTH", "node-a", "") == 29 && !strcmp(t, "spBv1.0/Plant 1/NBIRTH/node-a"));
    CHECK(sp_topic(t, sizeof t, "g", "DDATA", "n", "dev") > 0 && !strcmp(t, "spBv1.0/g/DDATA/n/dev"));
    CHECK(sp_topic(t, 10, "g", "NDATA", "n", nullptr) == -1);
    CHECK(sp_topic(t, 21, "g", "DDATA", "n", "dev") == -1 && sp_topic(t, 22, "g", "DDATA", "n", "dev") == 21);
    CHECK(!strcmp(sp_metric_name("/abs/x"), "abs/x") && !strcmp(sp_metric_name("a/b"), "a/b"));
    CHECK(!strcmp(sp_metric_name("{base}/pump/run"), "pump/run") && !strcmp(sp_metric_name("/{base}/pump"), "pump") && !strcmp(sp_metric_name("{base}"), "{base}") && !strcmp(sp_metric_name("a/{base}/b"), "a/{base}/b") && !strcmp(sp_metric_name("{x}/y"), "{x}/y"));
    { char o[96];
      CHECK(sp_metric_full(o, sizeof o, "{base}/{name}/x", "B", "P Q", "c") && !strcmp(o, "P_Q/x"));
      CHECK(sp_metric_full(o, sizeof o, "/{client}/{base}", "a/b", "n", "cid") && !strcmp(o, "cid/a/b"));
      CHECK(sp_metric_full(o, sizeof o, "{name}/x", nullptr, nullptr, nullptr) && !strcmp(o, "{name}/x"));
      CHECK(!sp_metric_full(o, 5, "{client}", "B", "n", "toolong") ); }
    CHECK(sp_valid_id("") && sp_valid_id("Plant 1") && sp_valid_id("a-b_c.d") && sp_valid_id("caf\xc3\xa9"));
    CHECK(!sp_valid_id("a/b") && !sp_valid_id("a+b") && !sp_valid_id("a#") && !sp_valid_id("a\"b") && !sp_valid_id("a\\b") && !sp_valid_id("a\tb") && !sp_valid_id("a\nb"));
    CHECK(sp_valid_id("123456789012345678901234567890123456789") && !sp_valid_id("1234567890123456789012345678901234567890"));
    CHECK(sp_valid_host("") && sp_valid_host("pool.ntp.org") && sp_valid_host("10.0.0.1") && !sp_valid_host("a b") && !sp_valid_host("a/b") && !sp_valid_host("a_b"));
    CHECK(!sp_tag_due(true, 5, 5, 1000, 0) && !sp_tag_due(true, 6, 5, 50, 0) && sp_tag_due(true, 6, 5, 100, 0) && sp_tag_due(false, 5, 5, 0, 0));
    CHECK(sp_tag_due(true, 6, 5, 100, 4294967290u) && !sp_tag_due(true, 6, 5, 5, 4294967290u));   // millis wrap
    CHECK(sp_time_ms(0, 0) == 0 && sp_time_ms(1699999999, 0) == 0 && sp_time_ms(1700000000, 123456) == 1700000000123ULL && sp_time_ms(1790000000, 999999) == 1790000000999ULL);
  }

  // ---- same conversion rules as the plain topics (mqtt_parse_payload) ----
  {
    const char* nums[] = { "0", "1", "-1", "2.5", "-2.5", "12.9", "1e12", "-1e12", "2147483647", "2147483648", "-2147483648", "-2147483649", "0.0001", "255", "-0" };
    for (const char* s : nums) for (char ty : { 'b', 'i', 'f' }) {
      int32_t a = 0, b = 0; double d = strtod(s, nullptr);
      bool ra = mqtt_parse_payload(s, strlen(s), ty, &a), rb = sp_num_to_raw(d, ty, &b);
      CHECK(ra && rb && a == b);
    }
    int32_t r; CHECK(!sp_num_to_raw(0.0 / 0.0 + (double)(strlen("") ), 'i', &r));
  }
  printf(fails ? "sparkplug FAILED\n" : "sparkplug ok\n");
  return fails ? 1 : 0;
}
