import type { Tone } from "../../components/ui/StatTile";
import type { CallCampaignStatus } from "../../lib/voice/types";

export const CAMPAIGN_TONE: Record<CallCampaignStatus, Tone | "neutral"> = {
  draft: "neutral",
  running: "blue",
  paused: "amber",
  completed: "green",
};
