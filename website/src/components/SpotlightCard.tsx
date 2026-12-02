import { useRef, type MouseEvent, type ReactNode } from "react";

interface SpotlightCardProps {
  children: ReactNode;
  className?: string;
  accent?: "violet" | "gold" | "emerald" | "cyan";
}

const ACCENT_RGBA: Record<NonNullable<SpotlightCardProps["accent"]>, string> = {
  violet: "168, 85, 247",
  gold: "245, 194, 107",
  emerald: "16, 185, 129",
  cyan: "34, 211, 238",
};

export default function SpotlightCard({
  children,
  className = "",
  accent = "violet",
}: SpotlightCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const rgb = ACCENT_RGBA[accent];

  function handleMouseMove(e: MouseEvent<HTMLDivElement>) {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--spot-x", `${e.clientX - rect.left}px`);
    el.style.setProperty("--spot-y", `${e.clientY - rect.top}px`);
    el.style.setProperty("--spot-opacity", "1");
  }

  function handleMouseLeave() {
    const el = cardRef.current;
    if (!el) return;
    el.style.setProperty("--spot-opacity", "0");
  }

  return (
    <div
      ref={cardRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={`group relative overflow-hidden rounded-2xl border border-white/[0.085] bg-gradient-to-b from-[#131829]/90 to-[#0a0d17]/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors duration-300 hover:border-white/[0.16] ${className}`}
      style={
        {
          "--spot-x": "50%",
          "--spot-y": "50%",
          "--spot-opacity": "0",
        } as React.CSSProperties
      }
    >
      {/* Dynamic cursor radial ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: "var(--spot-opacity)",
          background: `radial-gradient(460px circle at var(--spot-x) var(--spot-y), rgba(${rgb}, 0.14), transparent 65%)`,
        }}
      />
      {/* Top specular highlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/15 to-transparent"
      />
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}
