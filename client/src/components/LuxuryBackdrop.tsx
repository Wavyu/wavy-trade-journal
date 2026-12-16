import { useAppearance } from '../lib/appearance';

export function LuxuryBackdrop() {
  const { resolvedTheme, mode, softBlur, imageUrl } = useAppearance();
  const isLight = resolvedTheme === 'light';
  const showCustom = mode === 'custom' && Boolean(imageUrl);

  return (
    <div
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden transition-colors duration-300"
      style={{ backgroundColor: isLight ? '#ECEFF4' : '#0A0A0C' }}
      aria-hidden="true"
    >
      {showCustom && imageUrl ? (
        <>
          <img
            src={imageUrl}
            alt=""
            className={`absolute inset-0 h-full w-full object-cover transition-[filter,transform] duration-300 ease-out ${
              softBlur ? 'scale-[1.03] blur-[3.5px]' : 'scale-100 blur-0'
            }`}
          />
          <div
            className="absolute inset-0 transition-opacity duration-300"
            style={{
              background: isLight
                ? softBlur
                  ? 'linear-gradient(180deg, rgba(244, 246, 250, 0.58) 0%, rgba(238, 241, 246, 0.46) 50%, rgba(244, 246, 250, 0.64) 100%), radial-gradient(ellipse 75% 55% at 50% 0%, rgba(255, 255, 255, 0.35) 0%, transparent 70%)'
                  : 'linear-gradient(180deg, rgba(244, 246, 250, 0.30) 0%, rgba(238, 241, 246, 0.22) 50%, rgba(244, 246, 250, 0.38) 100%)'
                : softBlur
                ? 'linear-gradient(180deg, rgba(10, 10, 12, 0.56) 0%, rgba(16, 16, 20, 0.46) 50%, rgba(10, 10, 12, 0.64) 100%), radial-gradient(ellipse 75% 55% at 50% 0%, rgba(255, 255, 255, 0.04) 0%, transparent 70%)'
                : 'linear-gradient(180deg, rgba(10, 10, 12, 0.34) 0%, rgba(10, 10, 12, 0.28) 50%, rgba(10, 10, 12, 0.42) 100%)',
            }}
          />
        </>
      ) : (
        <div
          className="absolute inset-0"
          style={{
            background: isLight
              ? 'radial-gradient(ellipse 70% 50% at 50% -10%, rgba(255, 255, 255, 0.92) 0%, transparent 72%), radial-gradient(ellipse 55% 45% at 88% 92%, rgba(148, 163, 184, 0.16) 0%, transparent 65%)'
              : 'radial-gradient(ellipse 65% 45% at 50% -8%, rgba(255, 255, 255, 0.038) 0%, transparent 70%), radial-gradient(ellipse 50% 40% at 85% 92%, rgba(142, 142, 147, 0.028) 0%, transparent 65%)',
          }}
        />
      )}
    </div>
  );
}
