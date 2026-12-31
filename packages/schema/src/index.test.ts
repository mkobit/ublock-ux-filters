import { describe, expect, test } from "bun:test";
import {
  formatFilterName,
  matchesAllowedDomain,
  parseBundleMeta,
  parseFilterId,
  parseFilterName,
  parseHost,
  parseHostMeta,
  selectFilters,
  splitFilterToken,
  stripFragmentHeaders,
} from "./index.ts";

const variant = {
  file: "dark-mode-github-dark.ubo",
  description: "Dark theme for eBay",
  tags: ["dark-mode"],
};
const host = {
  host: "ebay.com",
  display_name: "eBay",
  allowed_domains: ["ebay.*"],
  default_variant: "dark-mode-github-dark",
  variants: { "dark-mode-github-dark": variant },
};
const set = { name: "dark-mode", description: "Dark themes" };

describe("Host descriptors", () => {
  test("Preserves wildcard domains, a default, and variant metadata", () => {
    const result = parseHostMeta(
      {
        ...host,
        variants: {
          "dark-mode-github-dark": {
            ...variant,
            includes: ["news.ycombinator.com/base"],
          },
        },
        aliases: {
          "old-dark": "dark-mode-github-dark",
          "ebay.com/old-theme": "ebay.com/dark-mode-github-dark",
        },
      },
      "ebay.com",
    );
    expect<unknown>({
      ...result,
      variants: Object.fromEntries(result.variants),
    }).toEqual({
      host: "ebay.com",
      display_name: "eBay",
      allowed_domains: ["ebay.*"],
      default_variant: "dark-mode-github-dark",
      variants: {
        "dark-mode-github-dark": {
          file: "dark-mode-github-dark.ubo",
          description: "Dark theme for eBay",
          tags: ["dark-mode"],
          includes: ["news.ycombinator.com/base"],
        },
      },
      aliases: [
        ["ebay.com/old-theme", "ebay.com/dark-mode-github-dark"],
        ["ebay.com/old-dark", "ebay.com/dark-mode-github-dark"],
      ],
    });
  });

  test("Accepts a subdomain without a default or aliases", () => {
    const result = parseHostMeta(
      {
        host: "news.ycombinator.com",
        display_name: "Hacker News",
        allowed_domains: ["news.ycombinator.com"],
        variants: { "dark-mode-github-dark": variant },
      },
      "news.ycombinator.com",
    );

    expect<string>(result.host).toBe("news.ycombinator.com");
    expect(result).not.toHaveProperty("default_variant");
    expect(result).not.toHaveProperty("aliases");
  });

  test.each([
    [
      "The directory differs from the host",
      { ...host, host: "example.org" },
      /host/i,
    ],
    [
      "The display name has the wrong type",
      { ...host, display_name: 123 },
      /display_name/,
    ],
    [
      "Domains are not an array",
      { ...host, allowed_domains: "ebay.*" },
      /allowed_domains/,
    ],
    ["There are no variants", { ...host, variants: {} }, /variants/],
    [
      "The default variant does not exist",
      { ...host, default_variant: "missing" },
      /default_variant/,
    ],
    [
      "The default variant is inherited",
      { ...host, default_variant: "constructor" },
      /default_variant/,
    ],
    [
      "An alias has a malformed target",
      { ...host, aliases: { old: "ebay.com/" } },
      /aliases/,
    ],
    [
      "An unknown top-level host key is present",
      { ...host, extra_field: true },
      /extra_field.*known field/,
    ],
    [
      "An unknown variant key is present",
      {
        ...host,
        variants: {
          "dark-mode-github-dark": { ...variant, extra_variant_key: "x" },
        },
      },
      /extra_variant_key.*known field/,
    ],
    [
      "An allowed_domains entry is invalid",
      { ...host, allowed_domains: ["not a domain"] },
      /allowed_domains/,
    ],
    [
      "An allowed_domains entry is a bare TLD",
      { ...host, allowed_domains: ["com"] },
      /allowed_domains/,
    ],
    [
      "An allowed_domains wildcard is empty",
      { ...host, allowed_domains: [".*"] },
      /allowed_domains/,
    ],
    [
      "An allowed_domains entry uses an unsupported wildcard prefix",
      { ...host, allowed_domains: ["*.ebay.com"] },
      /allowed_domains/,
    ],
    [
      "A variant tag is not a lowercase slug",
      {
        ...host,
        variants: {
          "dark-mode-github-dark": { ...variant, tags: ["Dark_Mode"] },
        },
      },
      /tags\[0\].*slug/,
    ],
  ] as const)("%s", (_, raw, field) => {
    expect(() => parseHostMeta(raw, "ebay.com")).toThrow(field);
  });

  test.each([
    ["../other.ubo", "Path outside the host directory"],
    ["styles/../other.ubo", "Path with a parent segment"],
    ["/other.ubo", "Absolute path"],
    ["C:\\other.ubo", "Windows absolute path"],
    ["theme.txt", "Incorrect file extension"],
  ] as const)("Rejects %s (%s)", (file) => {
    expect(() =>
      parseHostMeta(
        {
          ...host,
          variants: { "dark-mode-github-dark": { ...variant, file } },
        },
        "ebay.com",
      ),
    ).toThrow(/file/);
  });

  test("Rejects an include without a variant", () => {
    expect(() =>
      parseHostMeta(
        {
          ...host,
          variants: {
            "dark-mode-github-dark": { ...variant, includes: ["ebay.com"] },
          },
        },
        "ebay.com",
      ),
    ).toThrow(/includes/);
  });

  test("Preserves valid preview metadata with multiple targets and wildcard TLDs", () => {
    const result = parseHostMeta(
      {
        ...host,
        allowed_domains: ["ebay.*", "example.org"],
        preview: {
          ci: false,
          targets: [
            {
              url: "https://www.ebay.com/sch/i.html?_nkw=keyboard",
              label: "ebay-search",
              ci: false,
              wait_for: ".srp-results",
            },
            {
              url: "https://www.ebay.co.uk/",
              label: "ebay-uk",
            },
            {
              url: "https://sub.example.org/items",
              label: "example-sub",
              ci: true,
            },
          ],
        },
      },
      "ebay.com",
    );

    expect<unknown>(result.preview).toEqual({
      ci: false,
      targets: [
        {
          url: "https://www.ebay.com/sch/i.html?_nkw=keyboard",
          label: "ebay-search",
          ci: false,
          wait_for: ".srp-results",
        },
        {
          url: "https://www.ebay.co.uk/",
          label: "ebay-uk",
        },
        {
          url: "https://sub.example.org/items",
          label: "example-sub",
          ci: true,
        },
      ],
    });
  });

  test("Omits preview when not configured", () => {
    const result = parseHostMeta(host, "ebay.com");
    expect(result).not.toHaveProperty("preview");
  });

  test.each([
    ["Empty preview targets", { targets: [] }, /preview\.targets/],
    [
      "Non-https preview URL",
      { targets: [{ url: "http://www.ebay.com/", label: "home" }] },
      /url/,
    ],
    [
      "Malformed preview URL",
      { targets: [{ url: "not-a-url", label: "home" }] },
      /url/,
    ],
    [
      "Preview URL outside allowed_domains",
      { targets: [{ url: "https://notebay.com/", label: "home" }] },
      /url/,
    ],
    [
      "Preview URL exceeding wildcard TLD suffix",
      { targets: [{ url: "https://ebay.com.evil.com/", label: "home" }] },
      /url/,
    ],
    [
      "Duplicate preview target labels",
      {
        targets: [
          { url: "https://www.ebay.com/", label: "home" },
          { url: "https://www.ebay.de/", label: "home" },
        ],
      },
      /label/,
    ],
    [
      "Invalid preview target label slug",
      { targets: [{ url: "https://www.ebay.com/", label: "Bad_Label" }] },
      /label/,
    ],
    [
      "Non-boolean preview.ci",
      { ci: "yes", targets: [{ url: "https://www.ebay.com/", label: "home" }] },
      /preview\.ci/,
    ],
    [
      "Non-boolean target.ci",
      { targets: [{ url: "https://www.ebay.com/", label: "home", ci: 1 }] },
      /ci/,
    ],
    [
      "Empty wait_for selector",
      {
        targets: [
          { url: "https://www.ebay.com/", label: "home", wait_for: "   " },
        ],
      },
      /wait_for/,
    ],
    [
      "Unknown preview key",
      {
        extra_preview: true,
        targets: [{ url: "https://www.ebay.com/", label: "home" }],
      },
      /extra_preview.*known field/,
    ],
    [
      "Unknown preview target key",
      {
        targets: [
          { url: "https://www.ebay.com/", label: "home", extra_target: true },
        ],
      },
      /extra_target.*known field/,
    ],
  ] as const)("Rejects preview: %s", (_, preview, field) => {
    expect(() => parseHostMeta({ ...host, preview }, "ebay.com")).toThrow(
      field,
    );
  });
});

describe("Bundle descriptors", () => {
  test("Accepts all-defaults without additional selectors", () => {
    const result = parseBundleMeta(
      {
        name: "all-defaults",
        description: "Default variants",
        mode: "all-defaults",
      },
      "all-defaults",
    );

    expect<unknown>(result).toEqual({
      name: "all-defaults",
      description: "Default variants",
      mode: "all-defaults",
    });
  });

  test("Allows optional inclusions in all-defaults mode", () => {
    expect<unknown>(
      parseBundleMeta(
        {
          ...set,
          mode: "all-defaults",
          include: ["ebay.com"],
        },
        "dark-mode",
      ),
    ).toEqual({
      name: "dark-mode",
      description: "Dark themes",
      mode: "all-defaults",
      include: [{ kind: "site", host: "ebay.com" }],
    });
  });

  test("Preserves a tag and exclusions", () => {
    expect<unknown>(
      parseBundleMeta(
        {
          ...set,
          mode: "tag",
          tag: "dark-mode",
          exclude: ["ebay.com", "news.ycombinator.com/base"],
        },
        "dark-mode",
      ),
    ).toEqual({
      name: "dark-mode",
      description: "Dark themes",
      mode: "tag",
      tag: "dark-mode",
      exclude: [
        { kind: "site", host: "ebay.com" },
        { kind: "filter", id: "news.ycombinator.com/base" },
      ],
    });
  });

  test("Allows optional inclusions in tag mode", () => {
    expect<unknown>(
      parseBundleMeta(
        {
          ...set,
          mode: "tag",
          tag: "dark-mode",
          include: ["ebay.com"],
        },
        "dark-mode",
      ),
    ).toEqual({
      name: "dark-mode",
      description: "Dark themes",
      mode: "tag",
      tag: "dark-mode",
      include: [{ kind: "site", host: "ebay.com" }],
    });
  });

  test("Preserves host and variant selections in explicit mode", () => {
    expect<unknown>(
      parseBundleMeta(
        {
          ...set,
          mode: "explicit",
          include: ["ebay.com", "news.ycombinator.com/base"],
        },
        "dark-mode",
      ),
    ).toEqual({
      name: "dark-mode",
      description: "Dark themes",
      mode: "explicit",
      include: [
        { kind: "site", host: "ebay.com" },
        { kind: "filter", id: "news.ycombinator.com/base" },
      ],
    });
  });

  test.each([
    [
      "The filename differs from the set name",
      { ...set, name: "other", mode: "tag", tag: "dark-mode" },
      /name/,
    ],
    [
      "The name is reserved",
      { ...set, name: "none", mode: "all-defaults" },
      /name/,
    ],
    ["The mode is unknown", { ...set, mode: "unknown" }, /mode/],
    ["Tag mode has no tag", { ...set, mode: "tag" }, /tag/],
    [
      "An inclusion has a malformed variant",
      { ...set, mode: "explicit", include: ["ebay.com/"] },
      /include/,
    ],
    [
      "An exclusion has the wrong type",
      { ...set, mode: "all-defaults", exclude: "ebay.com" },
      /exclude/,
    ],
    [
      "An unknown set key is present",
      { ...set, mode: "all-defaults", extra_set: 1 },
      /extra_set.*known field/,
    ],
    [
      "Tag mode has a non-slug tag",
      { ...set, mode: "tag", tag: "Dark_Mode" },
      /tag.*slug/,
    ],
    [
      "All-defaults mode includes a stray tag",
      { ...set, mode: "all-defaults", tag: "dark-mode" },
      /tag.*omitted/,
    ],
    [
      "Explicit mode includes a stray tag",
      {
        ...set,
        mode: "explicit",
        tag: "dark-mode",
        include: ["ebay.com"],
      },
      /tag.*omitted/,
    ],
    [
      "Explicit mode is missing include",
      { ...set, mode: "explicit" },
      /include/,
    ],
    [
      "Explicit mode has an empty include array",
      { ...set, mode: "explicit", include: [] },
      /include.*nonempty/,
    ],
  ] as const)("%s", (_, raw, field) => {
    expect(() => parseBundleMeta(raw, "dark-mode")).toThrow(field);
  });
});

describe("Filter tokens", () => {
  test.each([
    ["ebay.com", { kind: "site", host: "ebay.com" }],
    [
      "news.ycombinator.com/base",
      {
        kind: "filter",
        host: "news.ycombinator.com",
        variant: "base",
        id: "news.ycombinator.com/base",
      },
    ],
    ["ebay.com/", null],
    ["/base", null],
    ["ebay.com/base/old", null],
    ["ebay.com::path", null],
  ] as const)("Parses %s", (token, expected) => {
    expect<unknown>(splitFilterToken(token)).toEqual(expected);
  });
});

describe("matchesAllowedDomain", () => {
  test.each([
    ["ebay.com", "ebay.com", true],
    ["www.ebay.com", "ebay.com", true],
    ["www.ebay.co.uk", "ebay.*", true],
    ["ebay.*", "ebay.*", true],
    ["www.ebay.*", "ebay.*", true],
    ["ebay.*", "ebay.com", false],
    ["ebay.*", "www.ebay.*", false],
    ["notebay.*", "ebay.*", false],
    ["ebay.*", ".*", false],
  ] as const)(
    "matchesAllowedDomain(%s, %s) -> %s",
    (hostname, pattern, expected) => {
      expect(matchesAllowedDomain(hostname, pattern)).toBe(expected);
    },
  );
});

describe("stripFragmentHeaders", () => {
  test("Removes BOM, normalizes CRLF, and strips metadata header lines", () => {
    const raw = [
      "\uFEFF[Adblock Plus 2.0]",
      "! Title: example.com/minimal",
      "! Expires: 1 day",
      "! Version: abc1234",
      "! Homepage: https://example.com",
      "! Keep this comment",
      "example.com##.banner",
      "",
    ].join("\r\n");

    expect(stripFragmentHeaders(raw)).toBe(
      "! Keep this comment\nexample.com##.banner\n",
    );
  });
});

describe("Filter selection", () => {
  const readId = (text: string) => parseFilterId(text) ?? failFixture(text);
  function failFixture(text: string): never {
    throw new Error(`Invalid fixture: ${text}`);
  }
  const catalog = {
    ids: new Set(
      ["a.example/x", "a.example/y", "b.example/x", "c.example/z"].map(readId),
    ),
    defaults: new Map([
      [
        parseHost("a.example") ?? failFixture("a.example"),
        readId("a.example/x"),
      ],
      [
        parseHost("b.example") ?? failFixture("b.example"),
        readId("b.example/x"),
      ],
    ]),
    aliases: new Map([[readId("a.example/old"), readId("a.example/y")]]),
  };
  const bundle = ["a.example/x", "b.example/x"];
  const select = (
    include: string[],
    exclude: string[] = [],
    start = bundle,
  ) => {
    const parse = (text: string) => parseFilterName(text) ?? failFixture(text);
    const { ids, unknown } = selectFilters(
      catalog,
      start.map(readId),
      include.map(parse),
      exclude.map(parse),
    );
    return { ids: [...ids], unknown: unknown.map(formatFilterName) };
  };

  test("adds to the bundle and removes from it", () => {
    expect<unknown>(select([]).ids).toEqual(bundle);
    expect<unknown>(select(["c.example/z"]).ids).toEqual([
      ...bundle,
      "c.example/z",
    ]);
    expect<unknown>(select([], ["a.example"]).ids).toEqual(["b.example/x"]);
    expect<unknown>(select(["b.example"], [], []).ids).toEqual(["b.example/x"]);
  });

  test("include keeps the filters that the bundle has for that site", () => {
    expect<unknown>(select(["a.example/y"]).ids).toEqual([
      "a.example/x",
      "a.example/y",
      "b.example/x",
    ]);
  });

  test("include and exclude together replace one filter with another", () => {
    expect<unknown>(select(["a.example/y"], ["a.example/x"]).ids).toEqual([
      "a.example/y",
      "b.example/x",
    ]);
  });

  test("exclude always wins", () => {
    expect<unknown>(select(["a.example/y"], ["a.example"]).ids).toEqual([
      "b.example/x",
    ]);
    expect<unknown>(select(["a.example/y"], ["a.example/y"]).ids).toEqual(
      bundle,
    );
  });

  test("the order and number of names do not change the result", () => {
    const names = ["a.example/y", "c.example/z", "a.example/old"];
    const expected = select(names);
    expect<unknown>(select([...names].reverse())).toEqual(expected);
    expect<unknown>(select([...names, ...names])).toEqual(expected);
    expect<unknown>(select(names, [], [...bundle].reverse())).toEqual(expected);
    // Applying the same selection to its result changes nothing.
    expect<unknown>(select(names, [], expected.ids)).toEqual(expected);
  });

  test("an unknown name changes nothing and is reported", () => {
    expect<unknown>(
      select(["a.example/gone", "c.example"], ["d.example"]),
    ).toEqual({
      ids: bundle,
      unknown: ["a.example/gone", "c.example", "d.example"],
    });
  });
});
