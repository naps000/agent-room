// Secret scrubber shared by the server and the local bridge CLI. Zero dependencies.
// It is pattern based: it catches common credential shapes, not every possible
// secret and not personal data. Prefer sending less over trusting the scrubber.

/** @param {string} kind */
const tag = (kind) => "[REDACTED:" + kind + "]";

const SENSITIVE_KEY =
  /(?:secret|token|passw(?:or)?d|passphrase|credentials?|cookies?|authorization|api[_-]?key|private[_-]?key|access[_-]?key|[_-]key)$/i;
const SCHEMA_KEY = /(?:primary|foreign|unique|sort|partition)[_-]key$/i;
const EMPTY_VALUE = /^(?:undefined|null|true|false|none)$/i;

/** @param {string} name */
const isSensitiveName = (name) => SENSITIVE_KEY.test(name) && !SCHEMA_KEY.test(name);

/** @type {[RegExp, string][]} */
const TOKEN_SHAPES = [
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, "jwt"],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, "api-key"],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, "api-key"],
  [/\bwhsec_[A-Za-z0-9+/=]{8,}/g, "api-key"],
  [/\bgh[pousr]_[A-Za-z0-9]{8,}/g, "github-token"],
  [/\bgithub_pat_[A-Za-z0-9_]{8,}/g, "github-token"],
  [/\bglpat-[A-Za-z0-9_-]{8,}/g, "gitlab-token"],
  [/\bnpm_[A-Za-z0-9]{20,}/g, "npm-token"],
  [/\bxai-[A-Za-z0-9_-]{8,}/g, "api-key"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{12,}/g, "aws-key"],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, "api-key"],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{8,}/g, "slack-token"],
  [/\bar_[a-z0-9-]{3,40}_[A-Za-z0-9-]{8,}/g, "room-token"],
];

/**
 * Redact credentials inside free text.
 * @param {string} input
 * @returns {string}
 */
export function scrubText(input) {
  let text = input;
  text = text.replace(
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
    tag("private-key"),
  );
  text = text.replace(
    /\b(set-cookie|cookie)((?:\\*["'])?\s*[:=]\s*)(?:\\*"[^"\r\n]*"|\\*'[^'\r\n]*'|[^\r\n"']+)/gi,
    (_m, name, sep) => name + sep + tag("cookie"),
  );
  text = text.replace(
    /\b((?:proxy-)?authorization)((?:\\*["'])?\s*[:=]\s*(?:\\*["'])?)(?:[a-z][a-z0-9-]{0,20}[ \t]+)?[^\s"',;\\]+/gi,
    (_m, name, sep) => name + sep + tag("authorization"),
  );
  text = text.replace(/\b(bearer)\s+([A-Za-z0-9._~+/=-]{8,})/gi, (match, word, value) =>
    /^[a-z]{1,19}[.,]?$/.test(value) ? match : word + " " + tag("bearer"),
  );
  text = text.replace(
    /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql):\/\/[^\s"'<>\\]+/gi,
    tag("connection-string"),
  );
  text = text.replace(/\b([a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/:@"']{0,200}:[^\s/@"']{1,200}@/gi, (_m, scheme) => scheme + tag("userinfo") + "@");
  for (const [pattern, kind] of TOKEN_SHAPES) text = text.replace(pattern, tag(kind));
  text = text.replace(
    /\b([A-Za-z0-9_.-]{0,80}(?:api[_-]?key|private[_-]?key|access[_-]?key|[_-]key|secret|token|passw(?:or)?d|passphrase|credentials?))((?:\\*["'])?\s*[:=]\s*)(\\*"[^"\r\n]*"|\\*'[^'\r\n]*'|[^\s"',;&}\\]+)/gi,
    (match, name, sep, value) => {
      const bare = value.replace(/[\\"']/g, "");
      if (!bare || EMPTY_VALUE.test(bare) || bare.startsWith("[REDACTED") || !isSensitiveName(name)) return match;
      return name + sep + tag("secret");
    },
  );
  text = text.replace(/([?&](?:key|sig|signature|code|auth)=)[^&\s"'#]+/gi, (_m, name) => name + tag("secret"));
  return text;
}

/**
 * Recursively scrub JSON-like data. Values under credential-looking keys are
 * replaced whole, including HAR style { name, value } header pairs.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
export function scrubValue(value, depth = 0) {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > 24) return "[TRUNCATED: nested too deeply]";
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === "string" && isSensitiveName(value[0]) && typeof value[1] === "string") {
      return [value[0], tag("secret")];
    }
    return value.map((item) => scrubValue(item, depth + 1));
  }
  const entries = Object.entries(value);
  const pair = /** @type {{ name?: unknown }} */ (value);
  const sensitivePair = typeof pair.name === "string" && isSensitiveName(pair.name);
  return Object.fromEntries(
    entries.map(([key, item]) => {
      const hide = (isSensitiveName(key) || (sensitivePair && key === "value")) && item !== null && item !== "" && typeof item !== "boolean";
      return [scrubText(key), hide ? tag("secret") : scrubValue(item, depth + 1)];
    }),
  );
}
