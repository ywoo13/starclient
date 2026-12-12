import type { Env } from './platform';
import type { Rule } from './types';

function ruleMatches(rule: Rule, env: Env): boolean {
  if (rule.os) {
    const { name, arch, version } = rule.os;
    if (name && name !== env.os) return false;
    if (arch && arch !== env.arch) return false;
    if (version && !new RegExp(version).test(env.osVersion)) return false;
  }
  if (rule.features) {
    for (const [key, expected] of Object.entries(rule.features)) {
      if ((env.features[key] ?? false) !== expected) return false;
    }
  }
  return true;
}

/** Mojang 규칙 평가: 규칙이 없으면 허용, 있으면 "일치하는 마지막 규칙"의 action을 따른다. */
export function rulesAllow(rules: Rule[] | undefined, env: Env): boolean {
  if (!rules || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    if (ruleMatches(rule, env)) allowed = rule.action === 'allow';
  }
  return allowed;
}
