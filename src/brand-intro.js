import './brand-intro.css';

const visitKey = 'airchord.brand-intro';
let initialized = false;

export function animateBrandIntro() {
  if (initialized || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
    !globalThis.Element?.prototype.animate) return;
  initialized = true;
  try {
    if (sessionStorage.getItem(visitKey)) return;
    sessionStorage.setItem(visitKey, '1');
  } catch {
    // The animation can still play once when browser storage is unavailable.
  }

  const overlay = document.createElement('div');
  overlay.className = 'brand-intro';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div class="brand-intro__word">
      <span class="brand-intro__pair"><span class="brand-intro__initial">A</span><span class="brand-intro__fold">IR</span></span><span class="brand-intro__pair"><span class="brand-intro__initial">C</span><span class="brand-intro__fold">HORD</span></span>
    </div>
    <img class="brand-intro__mark" alt="" width="64" height="64">
  `;
  const word = overlay.querySelector('.brand-intro__word');
  const mark = overlay.querySelector('.brand-intro__mark');
  mark.src = document.querySelector('link[rel~="icon"]')?.href ?? new URL('favicon.svg', document.baseURI).href;
  document.body.append(overlay);

  const pairs = [...word.querySelectorAll('.brand-intro__pair')];
  const initials = pairs.map((pair) => pair.querySelector('.brand-intro__initial'));
  const [a, c] = initials.map((initial) => initial.getBoundingClientRect());
  const bounds = word.getBoundingClientRect();
  const gap = a.width * 0.03;
  const left = bounds.left + (bounds.width - a.width - c.width - gap) / 2;
  const targets = [left - a.left, left + a.width + gap - c.left];
  const foldMotion = { delay: 255, duration: 550, easing: 'cubic-bezier(.55, .06, .2, 1)', fill: 'forwards' };

  word.animate([
    { transform: 'translateY(7px) scale(.98)', opacity: 0 },
    { transform: 'none', opacity: 1 },
  ], { duration: 200, easing: 'ease-out' });

  pairs.forEach((pair, index) => {
    pair.animate([
      { transform: 'translateX(0)' },
      { transform: `translateX(${targets[index]}px)` },
    ], foldMotion);
    pair.querySelector('.brand-intro__fold').animate([
      { transform: 'rotateY(0deg)', opacity: 1 },
      { offset: .54, transform: 'translateX(-.055em) rotateY(46deg)', opacity: 1 },
      { offset: .81, transform: 'translateX(-.15em) rotateY(76deg)', opacity: .58 },
      { transform: 'translateX(-.23em) rotateY(92deg)', opacity: 0 },
    ], foldMotion);
  });

  word.animate([{ opacity: 1 }, { opacity: 0 }], {
    delay: 820, duration: 130, easing: 'ease-out', fill: 'forwards',
  });
  mark.animate([
    { opacity: 0, transform: 'scale(.82)' },
    { offset: .72, opacity: 1, transform: 'scale(1.025)' },
    { opacity: 1, transform: 'scale(1)' },
  ], { delay: 862, duration: 218, easing: 'cubic-bezier(.22, .61, .36, 1)', fill: 'forwards' });

  const fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
    delay: 1235, duration: 240, easing: 'ease-in-out', fill: 'forwards',
  });
  const remove = () => overlay.remove();
  const timeout = setTimeout(remove, 1800);
  fade.finished.then(remove, remove).finally(() => clearTimeout(timeout));
}
