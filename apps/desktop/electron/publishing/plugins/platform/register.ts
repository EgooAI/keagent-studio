import type { SocialPlatform } from "@keagent/shared-types";
export const PLATFORM_REGISTRY = {
  channels: true,
  douyin: true,
} as const;
export type PlatformId = SocialPlatform;
