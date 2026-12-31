/**
 * The key formats this package recognizes, as one regular expression source: the tool view's mask, `redactErrorMessage`
 * and the workspace export's scanner all read it, so a new format is added here only. Case-sensitive. No imports: the
 * tool view runs in the browser.
 */

/** Where a format that also ends ordinary words ("task-", "etc_") may begin. The letter of an escaped line break does not
 * count as part of the word, and stays: without it the text around the key would no longer parse as JSON. */
const START = String.raw`(?:\b|(?<=\\[nrt]))`
/** How another key begins, for a private key whose end is missing. Each holds a sign that no line of a private key can hold.
 * `AKIA` is not here, and `AIza` only with such a sign: a line can begin with them, so what follows is hidden as well. */
const NEXT_KEY = String.raw`(?:(?:[prs]k|tc|whsec|gh[oprsu]|github|xox[abposr]|glpat|npm|hf|r8|gsk|xai|lak|ya29)[-_.]|AIza(?=[0-9A-Za-z]{0,34}[_-])[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{10,}\.eyJ)`
/** What stands between a private key's letters, for real or, inside JSON, as an escape. Only whole escapes, so that a quote
 * after the key keeps its backslash. */
const BREAK = String.raw`(?:[\r\n\t ]|\\+(?:[nrt/]|u00(?:0[9AaDd]|2[BbFf]|3[Dd])))`

export const KEY_FORMATS = [
  String.raw`${START}sk-[A-Za-z0-9_-]{20,}`,
  String.raw`${START}[prs]k_(?:live|test|sb)_[A-Za-z0-9_]{12,}`,
  // One run with a digit in it: `pk_customers_region` and `pk_organizationmemberships` name database constraints.
  String.raw`${START}(?:pk|tc)_(?=[A-Za-z]*\d)[A-Za-z0-9]{20,}`,
  String.raw`whsec_[A-Za-z0-9+/=]{16,}`,
  String.raw`gh[po]_[A-Za-z0-9_-]{16,}`,
  String.raw`gh[rsu]_[A-Za-z0-9]{30,}`,
  String.raw`github_pat_[A-Za-z0-9_]{40,}`,
  String.raw`xox[abposr]-[A-Za-z0-9_-]{10,}`,
  String.raw`AKIA[0-9A-Z]{16}`,
  String.raw`AIza[0-9A-Za-z_-]{35}`,
  String.raw`ya29\.[0-9A-Za-z_-]{20,}`,
  String.raw`glpat-[A-Za-z0-9_-]{20,}`,
  String.raw`npm_[A-Za-z0-9]{36}`,
  String.raw`hf_[A-Za-z0-9]{30,}`,
  String.raw`r8_[A-Za-z0-9]{30,}`,
  String.raw`gsk_[A-Za-z0-9]{40,}`,
  String.raw`xai-[A-Za-z0-9]{40,}`,
  String.raw`lak_[A-Za-z0-9_-]{16,}`,
  // From the first "eyJ" of a run only, so that a long run of them is read once and not once for each.
  String.raw`(?<!eyJ[A-Za-z0-9_-]*?)eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`,
  // A whole block is hidden whatever it holds. Only one whose end is missing is read letter by letter.
  String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY-----`,
  String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[A-Za-z0-9+/=]|${BREAK}+(?!${NEXT_KEY})[A-Za-z0-9+/=])*`,
].join('|')
