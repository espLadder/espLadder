// Extra checks for entries in the shared registry (registry/). Boards are plain data and checkBoard already holds them to a
// short list of allowed fields. Libraries are C++ that ends up in firmware driving real machinery, so a registry
// library also has to pass this lint.
//
// WHAT THIS IS: a tripwire. It refuses the things a ladder library has no reason to do (networking, over the air
// updates, writing flash, inline assembly, shell calls, hiding names with token pasting) and it flags what a person
// should look at (file systems, raw memory writes, restarts, dependencies that talk to a network).
// WHAT THIS IS NOT: proof. C++ cannot be proven safe by a script, and a determined author can write code that
// passes. The real control is that a person reads every library before it is published, and that versions are
// pinned so the code cannot change afterwards. See registry/README.md.
//
// lintManifest(man, { strict }) -> { errors: [text], review: [text] }
//   errors  stop the entry from being published.
//   review  do not stop it, but mark it for a closer human look (and make it tier "source").
// strict (registry mode) also requires every dependency to be pinned to an exact version or commit.

// Headers that are fine without being listed anywhere: the Arduino core and the C and C++ basics.
const SYSTEM_OK = new Set(['Arduino.h', 'Wire.h', 'SPI.h', 'math.h', 'stdint.h', 'stdio.h', 'stdlib.h', 'string.h', 'stdbool.h', 'limits.h', 'float.h', 'cmath', 'cstdint', 'cstring', 'cstdio', 'cstdlib', 'climits', 'cfloat']);
// Refused whatever else is true: network, radio, over the air update, flash and partition access, raw networking stack.
const BLOCKED_HEADER = /^(WiFi\w*|HTTPClient|HTTPUpdate\w*|WebServer|AsyncTCP|ESPAsync\w*|Update|ArduinoOTA|ETH|esp_ota\w*|esp_https_ota|esp_http\w*|esp_wifi\w*|esp_now|esp_netif\w*|esp_event\w*|esp_partition|esp_flash\w*|spi_flash\w*|esp_bt\w*|esp_gap\w*|esp_gatt\w*|BluetoothSerial|BLE\w*|mbedtls\/.*|lwip\/.*|sys\/socket|netdb|netinet\/.*|arpa\/.*|dlfcn)\.?(h|hpp)?$/i;
// Looked at by a person, not refused: storage and anything that reaches outside the library's own job.
const REVIEW_HEADER = /^(FS|LittleFS|SPIFFS|SD|SD_MMC|Preferences|nvs\w*|esp_system|esp_sleep)\.?(h|hpp)?$/i;
const REVIEW_DEP = /wifi|http|ota\b|async|web ?server|websocket|ethernet|bluetooth|\bble\b|socket|tls|ssl|mqtt|telegram|firebase|cloud|blynk|thingspeak/i;

// A PlatformIO registry name pinned to one exact version, or a GitHub repository pinned to one full commit.
const PIN_REGISTRY = /^[A-Za-z0-9_.\-]+\/[A-Za-z0-9_.\- ]+@\d+\.\d+\.\d+$/;
const PIN_GIT = /^https:\/\/github\.com\/[A-Za-z0-9_.\-]+\/[A-Za-z0-9_.\-]+(\.git)?#[0-9a-f]{40}$/;
export const isGitDep = (d) => /^(https:\/\/|git@)/.test(String(d));

// Comments out, string contents emptied, so a pattern cannot hide inside "..." or after a "//" that is really inside text.
export function stripCode(src) {
  let out = '', i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; out += ' '; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; out += ' '; continue; }
    if (c === 'R' && d === '"') {                       // raw string R"delim( ... )delim"
      const m = /^R"([^()\\\s]{0,16})\(/.exec(src.slice(i));
      if (m) { const end = src.indexOf(`)${m[1]}"`, i + m[0].length); i = end < 0 ? n : end + m[1].length + 2; out += '""'; continue; }
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      i = j + 1; out += c + c; continue;
    }
    out += c; i++;
  }
  return out;
}

// Every piece of C++ a manifest carries, with a name for where it is.
export function codeOf(man) {
  const parts = [];
  for (const k of ['preamble', 'new', 'init', 'post']) if (typeof man[k] === 'string') parts.push([k, man[k]]);
  for (const f of man.functions || []) for (const k of ['code', 'expr', 'off']) if (typeof f[k] === 'string') parts.push([`${f.name || f.id}.${k}`, f[k]]);
  for (const [rel, text] of Object.entries(man.files || {})) if (/\.(h|hpp|hh|c|cc|cpp)$/i.test(rel) && typeof text === 'string') parts.push([rel, text]);
  return parts;
}

const BAN = [
  [/\b(asm|__asm__|__asm|_asm)\b/, 'inline assembly'],
  [/\b(system|popen|execl|execlp|execle|execv|execvp|execve|fork|dlopen|dlsym|mprotect)\s*\(/, 'running programs or loading code at run time'],
  [/\b(socket|sendto|recvfrom|getaddrinfo|gethostbyname|lwip_\w+)\s*\(/, 'network calls'],
  [/\b(esp_ota_\w+|esp_https_ota|esp_partition_\w+|esp_flash_\w+|spi_flash_\w+|esp_wifi_\w+|esp_now_\w+|esp_http\w*|esp_netif_\w+|esp_bt_\w+)\b/, 'over the air update, flash or radio calls'],
  [/\b(WiFi|WiFiClient|WiFiClientSecure|WiFiServer|WiFiUDP|HTTPClient|WebServer|AsyncWebServer|ArduinoOTA|BluetoothSerial|BLEDevice)\b/, 'network or radio objects'],
  [/\bUpdate\s*\.\s*(begin|write|writeStream|end)\b/, 'firmware update calls'],
  [/##/, 'token pasting (##), which can build a blocked name out of pieces'],
  [/%:|<%|%>|\?\?[=\/'()!<>\-]/, 'digraphs or trigraphs, which can spell # and other characters in disguise'],
  [/\\/, 'a backslash outside text (escaped characters in a name can hide it from this check)'],
];
const FLAG = [
  [/#\s*pragma\s+(?!once\b)/, 'a #pragma other than "once"'],
  [/\bextern\s*"C"/, 'extern "C" (declares functions by hand)'],
  [/\*\s*\(\s*(volatile\s+)?(unsigned\s+)?(u?int\d*_t|int|long|char)\s*\*\s*\)\s*(0x[0-9a-fA-F]+|\d{5,})/, 'a write to a fixed memory address'],
  [/\b(ESP\s*\.\s*restart|esp_restart|abort)\s*\(/, 'a restart or abort'],
  [/__attribute__/, '__attribute__ (can rename or alias symbols)'],
];

export function lintManifest(man, { strict = false } = {}) {
  const errors = [], review = [];
  if (!man || typeof man !== 'object') return { errors: ['not a library definition'], review };
  const dedupe = (a, s) => { if (!a.includes(s)) a.push(s); };

  // what the manifest says it includes, and the headers of its own files
  const own = new Set(Object.keys(man.files || {}).flatMap((rel) => { const seg = rel.split('/'); return [seg[seg.length - 1], seg.slice(1).join('/')]; }));
  const listed = new Set((man.include || []).map(String));
  const checkHeader = (name, where, fromList) => {
    if (BLOCKED_HEADER.test(name)) return dedupe(errors, `${where}: #include ${name} is a network, radio, update or flash header, which a ladder library may not use`);
    if (REVIEW_HEADER.test(name)) return dedupe(review, `${where}: includes ${name} (storage or system access)`);
    if (!fromList && !SYSTEM_OK.has(name) && !own.has(name) && !listed.has(name)) dedupe(errors, `${where}: #include ${name} is not in the library definition's "include" list and is not one of the library's own files`);
  };
  for (const h of man.include || []) {
    if (typeof h !== 'string' || !/^[A-Za-z0-9_.\-\/]{1,60}$/.test(h)) dedupe(errors, `include: "${h}" is not a plain header name`);
    else checkHeader(h, 'include', true);
  }

  for (const [where, raw] of codeOf(man)) {
    // a backslash at the end of a line joins it to the next, even inside "#include", so join first
    const text = raw.replace(/\\\r?\n/g, '');
    // includes are read from the raw text (stripCode would empty the quotes), line by line
    const code = stripCode(text);
    for (const line of text.split(/\r\n|\r|\n/)) {
      const m = /^\s*#\s*include\b(.*)$/.exec(line);
      if (!m) continue;
      const t = /^\s*[<"]([^>"]{1,80})[>"]\s*(?:\/\/.*|\/\*.*)?$/.exec(m[1]);
      if (!t) { dedupe(errors, `${where}: an #include must name one file in quotes or angle brackets`); continue; }
      checkHeader(t[1], where, false);
    }
    for (const [re, what] of BAN) if (re.test(code)) dedupe(errors, `${where}: uses ${what}`);
    for (const [re, what] of FLAG) if (re.test(code)) dedupe(review, `${where}: has ${what}`);
  }

  for (const d of man.deps || []) {
    const s = String(d);
    if (REVIEW_DEP.test(s)) dedupe(review, `dependency "${s}" looks like it talks to a network, check what it does`);
    if (isGitDep(s)) dedupe(review, `dependency "${s}" is a git repository, read it at that commit`);
    if (strict) {
      if (isGitDep(s) ? !PIN_GIT.test(s) : !PIN_REGISTRY.test(s)) dedupe(errors, `dependency "${s}" must be pinned: "owner/Name@1.2.3" (exact version, no ^ or ~) or "https://github.com/owner/repo#<40 character commit>"`);
    }
  }
  if (man.files && Object.keys(man.files).length) dedupe(review, 'carries its own C++ source files');
  return { errors, review };
}

// "data" for a board, "manifest" for a library that is only snippets plus pinned registry dependencies, "source" for one that
// carries its own files, pulls from git, or tripped a review flag. Shown to the user, and what a reviewer is told to read harder.
export function tierOf(kind, man, lint) {
  if (kind === 'board') return 'data';
  const git = (man.deps || []).some(isGitDep);
  return (man.files && Object.keys(man.files).length) || git || (lint && lint.review.length) ? 'source' : 'manifest';
}
