import { expect, test } from "bun:test";
import { aglintAdapter } from "./parser-adapter.ts";

test("Accepts a uBlock Origin cosmetic rule and counts active rules", async () => {
  const report = await aglintAdapter.lint(
    "fixture.ubo",
    [
      "! Theme rules",
      "",
      "example.com##html:style(color: black !important;)",
    ].join("\n"),
  );
  expect(report.ruleCount).toBe(1);
  expect(report.errors).toEqual([]);
});

test("Reports the location of malformed rules", async () => {
  const report = await aglintAdapter.lint(
    "fixture.ubo",
    "! Theme rules\nexample.com##",
  );
  expect(report.errors).toEqual([
    expect.objectContaining({ line: 2, rule: "syntax" }),
  ]);
});

test("Rejects malformed CSS within a cosmetic rule", async () => {
  const report = await aglintAdapter.lint(
    "fixture.ubo",
    "example.com##div:style(}",
  );
  expect(report.errors).toEqual([expect.objectContaining({ rule: "syntax" })]);
});

test("Rejects a network modifier unsupported by uBlock Origin", async () => {
  const report = await aglintAdapter.lint(
    "fixture.ubo",
    "||example.com^$app=chrome",
  );
  expect(report.errors).toEqual([
    expect.objectContaining({ rule: "no-invalid-modifiers" }),
  ]);
});

test.each([
  ["global element hiding", "##.ad", ["ebay.com"]],
  ["negated-only element hiding", "~reddit.com##.ad", ["ebay.com"]],
  ["off-domain element hiding", "github.com##.ad", ["ebay.com"]],
  ["mixed on-domain and off-domain", "ebay.com,github.com##.ad", ["ebay.com"]],
  [
    "wildcard TLD rule against concrete allowed_domains",
    "ebay.*##.ad",
    ["ebay.com"],
  ],
  ["global CSS injection", "##div:style(color: black;)", ["ebay.com"]],
  [
    "off-domain scriptlet injection",
    "github.com##+js(set-constant, foo, bar)",
    ["ebay.com"],
  ],
  ["off-domain HTML filtering", "github.com$$div", ["ebay.com"]],
  ["off-domain JS injection", "github.com#%#//scriptlet()", ["ebay.com"]],
  ["off-domain cosmetic exception", "github.com#@#.ad", ["ebay.com"]],
  ["unscoped network block", "/ads/banner", ["ebay.com"]],
  ["plain hostname network rule", "ebay.com", ["ebay.com"]],
  ["hosts file entry", "0.0.0.0 ebay.com", ["ebay.com"]],
  ["off-domain hostname anchor", "||github.com^$third-party", ["ebay.com"]],
  ["hostname anchor without an end", "||ebay.com", ["ebay.com"]],
  ["hostname anchor with a wildcard", "||ebay.*^", ["ebay.*"]],
  ["global request modification", "*$removeparam=utm_source", ["ebay.com"]],
  ["global policy injection", "$csp=script-src 'none'", ["ebay.com"]],
  ["global exception", "@@||github.com^", ["ebay.com"]],
  ["off-domain domain option", "||ebay.com^$domain=github.com", ["ebay.com"]],
  ["mixed domain option", "*$image,domain=ebay.com|github.com", ["ebay.com"]],
  ["negated-only domain option", "/ads/$domain=~github.com", ["ebay.com"]],
  ["off-domain from option", "/ads/$from=github.com", ["ebay.com"]],
] as const)(
  "Rejects %s under domain-scope",
  async (_, rule, allowedDomains) => {
    const report = await aglintAdapter.lint(
      "fixture.ubo",
      `! comment\n${rule}`,
      { allowedDomains },
    );
    expect(report.errors).toEqual([
      expect.objectContaining({ line: 2, rule: "domain-scope" }),
    ]);
  },
);

test.each([
  ["exact domain", "ebay.com##.ad", ["ebay.com"]],
  ["subdomain", "www.ebay.com##.ad", ["ebay.com"]],
  ["wildcard TLD matching concrete domain", "www.ebay.co.uk##.ad", ["ebay.*"]],
  ["wildcard TLD matching wildcard TLD", "ebay.*##.ad", ["ebay.*"]],
  [
    "subdomain wildcard TLD matching wildcard TLD",
    "www.ebay.*##.ad",
    ["ebay.*"],
  ],
  [
    "positive domain with negated exclusion",
    "ebay.com,~reddit.com##.ad",
    ["ebay.com"],
  ],
  ["cosmetic exception on allowed domain", "ebay.com#@#.ad", ["ebay.com"]],
  [
    "CSS injection on allowed domain",
    "ebay.com##div:style(color: black;)",
    ["ebay.com"],
  ],
  [
    "scriptlet injection on allowed domain",
    "ebay.com##+js(set-constant, foo, bar)",
    ["ebay.com"],
  ],
  ["anchored allowed hostname", "||ebay.com^$third-party", ["ebay.com"]],
  ["anchored allowed path", "||www.ebay.com/ads/", ["ebay.com"]],
  [
    "third-party target limited by domain option",
    "||accounts.google.com/gsi/$3p,domain=reddit.com",
    ["reddit.com"],
  ],
  [
    "from option with a negated exclusion",
    "/ads/$from=ebay.com|~pay.ebay.com",
    ["ebay.com"],
  ],
  ["scoped exception", "@@*$ghide,domain=ebay.com", ["ebay.com"]],
  ["entity domain option", "*$image,domain=ebay.*", ["ebay.*"]],
  ["comments and empty lines", "! comment\n\n! another comment", ["ebay.com"]],
] as const)(
  "Accepts %s under domain-scope",
  async (_, rule, allowedDomains) => {
    const report = await aglintAdapter.lint("fixture.ubo", rule, {
      allowedDomains,
    });
    expect(report.errors).toEqual([]);
  },
);
