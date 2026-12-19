import { presenceColor, presenceLabel, type PresenceStatus } from "@/api/presence";
import { makeTx } from "@/lib/tx";
import { useTweaks } from "@/tweaks/context";

export interface PresenceDotProps {
  status: PresenceStatus | undefined;
  /** Dot diameter in px (default 8). */
  size?: number;
}

/** respond.io parity: a green / amber / grey presence dot with an accessible label. */
export function PresenceDot({ status, size = 8 }: PresenceDotProps) {
  const { t } = useTweaks();
  const tx = makeTx(t.lang);
  const label = presenceLabel(status, tx);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      style={{
        display: "inline-block",
        width: size,
        height: size,
        borderRadius: "50%",
        background: presenceColor(status),
        flex: "none",
        boxShadow: "0 0 0 2px var(--bg-1)",
      }}
    />
  );
}
