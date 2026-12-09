export function LuxuryBackdrop() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-[#0A0A0C]" aria-hidden="true">
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 65% 45% at 50% -8%, rgba(255, 255, 255, 0.038) 0%, transparent 70%), radial-gradient(ellipse 50% 40% at 85% 92%, rgba(142, 142, 147, 0.028) 0%, transparent 65%)',
        }}
      />
    </div>
  );
}
