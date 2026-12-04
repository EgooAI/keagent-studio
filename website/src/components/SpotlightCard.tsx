import { useRef, type MouseEvent, type ReactNode } from "react";

interface SpotlightCardProps {
  children: ReactNode;
  className?: string;
  accent?: "violet" | "gold" | "emerald" | "cyan";
}

const ACCENT_RGBA: Record<NonNullable<SpotlightCardProps["accent"]>, string> = {
  violet: "124, 58, 237",
  gold: "217, 119, 6",
  emerald: "5, 150, 105",
  cyan: "2, 132, 199",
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
      className={`group relative overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-[0_14px_38px_-22px_rgba(15,23,42,0.12),0_2px_8px_-2px_rgba(15,23,42,0.04)] transition-all duration-300 hover:border-violet-300/80 hover:shadow-[0_20px_48px_-22px_rgba(124,58,237,0.16)] ${className}`}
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
          background: `radial-gradient(460px circle at var(--spot-x) var(--spot-y), rgba(${rgb}, 0.085), transparent 65%)`,
        }}
      />
      {/* Top specular highlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-violet-400/30 to-transparent"
      />
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}
