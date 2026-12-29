import type { LinterConfig } from "@adguard/aglint/linter";
import {
  createVisitorsForAnyCosmeticRule,
  createVisitorsForAnyNetworkRule,
  defineRule,
  LinterRuleSeverity,
  LinterRuleType,
  lint,
} from "@adguard/aglint/linter";
import { matchesAllowedDomain } from "@ubdf/schema";
import type { FilterParserAdapter } from "./compiler.ts";

interface DomainNode {
  value: string;
  exception: boolean;
}

interface CosmeticRuleNode {
  domains?: {
    children?: DomainNode[];
  };
}

interface ModifierNode {
  name: { value: string };
  value?: { value: string };
}

interface NetworkRuleNode {
  pattern: { value: string };
  modifiers?: {
    children: ModifierNode[];
  };
}

// A hostname anchor with a literal hostname and an explicit end.
// Without the end, "||example.com" also matches "example.community".
const anchoredHostname = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)+)[/^]/i;

function createDomainScopeRule(allowedDomains: readonly string[]) {
  return defineRule({
    meta: {
      type: LinterRuleType.Problem,
      docs: {
        name: "domain-scope",
        description:
          "Requires cosmetic and network rules to be limited to allowed_domains",
        recommended: true,
      },
    },
    create: (context) => {
      const isAllowed = (hostname: string) =>
        allowedDomains.some((pattern) =>
          matchesAllowedDomain(hostname, pattern),
        );
      const outsideMessage = (hostname: string) =>
        `Domain "${hostname}" is outside allowed_domains (${allowedDomains.join(", ")})`;

      const cosmetic = createVisitorsForAnyCosmeticRule(
        (node: CosmeticRuleNode) => {
          const positiveDomains = (node.domains?.children ?? []).filter(
            (domain) => !domain.exception,
          );
          if (positiveDomains.length === 0) {
            context.report({
              message:
                "Cosmetic rule must specify at least one positive domain matching allowed_domains",
              node,
            });
            return;
          }
          for (const domain of positiveDomains) {
            if (!isAllowed(domain.value)) {
              context.report({
                message: outsideMessage(domain.value),
                node: domain,
              });
            }
          }
        },
      );

      // Exception rules are also checked, because they remove protection.
      const network = createVisitorsForAnyNetworkRule(
        (node: NetworkRuleNode) => {
          const domainModifiers = (node.modifiers?.children ?? []).filter(
            ({ name }) => name.value === "domain" || name.value === "from",
          );
          // Without a domain option, the request target must be an allowed host.
          if (domainModifiers.length === 0) {
            const hostname = anchoredHostname.exec(node.pattern.value)?.[1];
            if (hostname === undefined || !isAllowed(hostname)) {
              context.report({
                message: `Network rule must use domain= or from=, or start with "||<host>^" or "||<host>/", with hosts in allowed_domains (${allowedDomains.join(", ")})`,
                node,
              });
            }
            return;
          }
          for (const modifier of domainModifiers) {
            const positiveDomains = (modifier.value?.value ?? "")
              .split("|")
              .filter((domain) => !domain.startsWith("~"));
            const outside = positiveDomains.find(
              (domain) => !isAllowed(domain),
            );
            if (positiveDomains.length === 0 || outside !== undefined) {
              context.report({
                message:
                  outside === undefined
                    ? `Network rule option ${modifier.name.value}= must include a positive domain in allowed_domains`
                    : outsideMessage(outside),
                node,
              });
              return;
            }
          }
        },
      );

      return { ...cosmetic, ...network };
    },
  });
}

const baseRules: LinterConfig["rules"] = {
  "no-invalid-modifiers": "error",
  "no-unsupported-css-pseudo-class": "error",
};

export const aglintAdapter: FilterParserAdapter = {
  async lint(filePath, content, options) {
    const allowedDomains = options?.allowedDomains;
    const config: LinterConfig = {
      rules:
        allowedDomains === undefined
          ? baseRules
          : { ...baseRules, "domain-scope": "error" },
      platforms: ["ubo_any"],
      allowInlineConfig: false,
    };
    const result = await lint({
      fileProps: { filePath, content, cwd: process.cwd() },
      config,
      loadRule: async (name) => {
        if (name === "domain-scope" && allowedDomains !== undefined) {
          return createDomainScopeRule(allowedDomains);
        }
        return (await import(`@adguard/aglint/rules/${name}`)).default;
      },
    });
    const rules = content
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          line !== "" &&
          !line.startsWith("!") &&
          !/^\[Adblock.*\]$/i.test(line),
      );
    return {
      filePath,
      ruleCount: rules.length,
      errors: result.problems
        .filter(
          (problem) =>
            problem.fatal || problem.severity === LinterRuleSeverity.Error,
        )
        .map((problem) => ({
          line: problem.position.start.line,
          rule: problem.ruleId ?? "syntax",
          message: problem.message,
        })),
    };
  },
};
