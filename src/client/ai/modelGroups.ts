import type { AiModelProfile, AiProfileStatus } from '../../shared/types.js';

export interface EffortVariant<T extends AiModelProfile = AiProfileStatus> {
  effortKey: string; // 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  effortLabel: string; // 'Low' | 'Medium' | 'High' | 'XHigh' | 'Max'
  profile: T;
}

export interface GroupedAiModel<T extends AiModelProfile = AiProfileStatus> {
  groupKey: string;
  displayName: string;
  baseModelId: string;
  /** Non-empty when this model has multiple effort variants (Low/Medium/High/XHigh/Max) */
  variants: EffortVariant<T>[];
  /** Default/representative profile for the group */
  defaultProfile: T;
}

const EFFORT_ORDER: Record<string, number> = {
  minimal: 0,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
};

const EFFORT_LABELS: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

const MODEL_EFFORT_SUFFIX = /^(.*?)[-_](minimal|low|medium|high|xhigh|max)$/i;
const NAME_EFFORT_SUFFIX = /^(.*?)\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i;

export function parseEffortVariant(profile: AiModelProfile): {
  baseModelId: string;
  baseName: string;
  effortKey: string | null;
  effortLabel: string | null;
} {
  const modelMatch = (profile.model || '').trim().match(MODEL_EFFORT_SUFFIX);
  const nameMatch = (profile.name || '').trim().match(NAME_EFFORT_SUFFIX);

  const effortKey = (modelMatch?.[2] || nameMatch?.[2] || '').toLowerCase() || null;
  if (!effortKey) {
    return {
      baseModelId: profile.model,
      baseName: profile.name,
      effortKey: null,
      effortLabel: null,
    };
  }

  return {
    baseModelId: modelMatch ? modelMatch[1] : profile.model,
    baseName: nameMatch ? nameMatch[1].trim() : profile.name.replace(NAME_EFFORT_SUFFIX, '$1').trim(),
    effortKey,
    effortLabel: EFFORT_LABELS[effortKey] || effortKey,
  };
}

/**
 * Groups AI model profiles that share the same base model and differ only by reasoning effort
 * (e.g. Low / Medium / High / XHigh) into a single selectable model entry with an effort selector.
 */
export function groupProfilesByEffort<T extends AiModelProfile>(profiles: T[]): GroupedAiModel<T>[] {
  const groups: GroupedAiModel<T>[] = [];
  const byKey = new Map<string, GroupedAiModel<T>>();

  for (const profile of profiles) {
    const parsed = parseEffortVariant(profile);

    if (!parsed.effortKey) {
      groups.push({
        groupKey: `single:${profile.id}`,
        displayName: profile.name,
        baseModelId: profile.model,
        variants: [],
        defaultProfile: profile,
      });
      continue;
    }

    const scopeKey = [
      profile.provider,
      profile.cliPreset || '',
      profile.cliCommand || '',
      profile.baseUrl || '',
      parsed.baseModelId.toLowerCase(),
    ].join('|');

    let group = byKey.get(scopeKey);
    if (!group) {
      group = {
        groupKey: `effort:${scopeKey}`,
        displayName: parsed.baseName || profile.name,
        baseModelId: parsed.baseModelId,
        variants: [],
        defaultProfile: profile,
      };
      byKey.set(scopeKey, group);
      groups.push(group);
    }

    if (!group.variants.some((v) => v.effortKey === parsed.effortKey)) {
      group.variants.push({
        effortKey: parsed.effortKey,
        effortLabel: parsed.effortLabel || parsed.effortKey,
        profile,
      });
    }
  }

  for (const group of groups) {
    if (group.variants.length <= 1) {
      // Single variant imported alone: display cleanly without a 1-item effort dropdown
      if (group.variants.length === 1) {
        group.defaultProfile = group.variants[0].profile;
        group.displayName = group.variants[0].profile.name;
        group.baseModelId = group.variants[0].profile.model;
        group.variants = [];
      }
      continue;
    }

    group.variants.sort(
      (a, b) => (EFFORT_ORDER[a.effortKey] ?? 99) - (EFFORT_ORDER[b.effortKey] ?? 99),
    );

    // Prefer 'high' or 'medium' as default variant when selecting the group
    const preferred =
      group.variants.find((v) => v.effortKey === 'high') ||
      group.variants.find((v) => v.effortKey === 'medium') ||
      group.variants[0];
    group.defaultProfile = preferred.profile;
  }

  return groups;
}

export function findGroupForProfile<T extends AiModelProfile>(
  groups: GroupedAiModel<T>[],
  profileId: string,
): { group: GroupedAiModel<T>; variant?: EffortVariant<T> } | null {
  for (const group of groups) {
    if (group.variants.length > 0) {
      const variant = group.variants.find((v) => v.profile.id === profileId);
      if (variant) return { group, variant };
    } else if (group.defaultProfile.id === profileId) {
      return { group };
    }
  }
  return null;
}
