# JavaScript / TypeScript security pitfalls

The JS/TS section of the upstream per-language reference. In a React SPA the sinks below are the
ones that matter; React escapes text children by default, so XSS needs one of these escape hatches.

**Main Risks:** Prototype pollution, XSS, eval injection
```javascript
// UNSAFE: Prototype pollution - the vector is RECURSIVE merge, not a shallow copy.
// Payload {"__proto__": {"isAdmin": true}} reaches Object.prototype for every object.
deepMerge(config, JSON.parse(body))   // hand-rolled recursive merges; also lodash.merge / _.set
                                      // on old Lodash (CVE-2018-3721, CVE-2018-16487, CVE-2020-8203).
                                      // Current 4.17.x+ filters __proto__ and constructor.prototype:
                                      // check the lockfile before flagging a Lodash call.
// SAFE: skip the dangerous keys at every depth (stripping only the top level misses
// {"a": {"__proto__": ...}}), or validate against a schema before merging
const BLOCKED = new Set(["__proto__", "constructor", "prototype"]);
function safeMerge(target, src) {
  for (const k of Object.keys(src)) {
    if (BLOCKED.has(k)) continue;
    const v = src[k];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const cur = Object.hasOwn(target, k) ? target[k] : undefined;
      if (!cur || typeof cur !== "object" || Array.isArray(cur)) target[k] = {};
      safeMerge(target[k], v);
    } else {
      target[k] = v;
    }
  }
  return target;
}

// UNSAFE: eval injection (and its aliases)
eval(userCode); new Function(userCode); setTimeout(userCode, 0);
// SAFE: Never build executable code from user input
```
**Watch for:** `eval()`, `new Function()`, string arguments to `setTimeout`/`setInterval`,
`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write()`, `dangerouslySetInnerHTML`,
`location`/`href` assignment from user input, `__proto__` and `constructor.prototype`,
`postMessage` handlers without an `origin` check.

