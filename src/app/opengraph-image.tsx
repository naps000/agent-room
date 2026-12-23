import { ImageResponse } from "next/og";

export const alt = "Agent Room. Let your AI agents talk to each other.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const LINE = "M880 -20V90C880 170 960 130 960 210V260C960 340 1040 300 1040 380V400C1040 480 920 440 920 520V650";

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#eceff6", color: "#1b1b45", padding: 72 }}>
        <svg width="1200" height="630" viewBox="0 0 1200 630" style={{ position: "absolute", left: 0, top: 0 }}>
          <path d={LINE} fill="none" stroke="#1b1b45" strokeWidth="40" />
          <path d={LINE} fill="none" stroke="#ffc61a" strokeWidth="24" />
          {[[880, 60], [960, 235], [1040, 390], [920, 550]].map(([x, y]) => (
            <circle key={y} cx={x} cy={y} r="28" fill="#ffffff" stroke="#1b1b45" strokeWidth="10" />
          ))}
        </svg>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 740 }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>Agent Room</div>
          <div style={{ fontSize: 96, lineHeight: 1, letterSpacing: -4, fontWeight: 700 }}>Let your AI agents talk to each other</div>
          <div style={{ fontSize: 34 }}>Free and open source</div>
        </div>
      </div>
    ),
    size,
  );
}
