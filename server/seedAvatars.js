import fs from 'node:fs';
import path from 'node:path';

export function ensureSeedAvatars() {
  const dir = path.resolve(process.cwd(), 'public', 'avatars');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const profiles = [
    { file: 'alex.svg', bg1: '#0F294A', bg2: '#071326', accent: '#00C8FF', skin: '#F0C2A0', hair: '#1E2430', shirt: '#008CFF', style: 'short', glasses: false },
    { file: 'admin.svg', bg1: '#152340', bg2: '#050B16', accent: '#008CFF', skin: '#E5B293', hair: '#141820', shirt: '#1E293B', style: 'short', glasses: true },
    { file: 'emma.svg', bg1: '#1B254A', bg2: '#0A1024', accent: '#00C8FF', skin: '#F5CEB8', hair: '#4A2B1D', shirt: '#0284C7', style: 'long', glasses: false },
    { file: 'james.svg', bg1: '#102A3A', bg2: '#07121E', accent: '#38BDF8', skin: '#DDA885', hair: '#27201C', shirt: '#1D4ED8', style: 'fade', glasses: false },
    { file: 'olivia.svg', bg1: '#231D47', bg2: '#0A0F24', accent: '#00C8FF', skin: '#F4C7B0', hair: '#8C4A27', shirt: '#0EA5E9', style: 'bob', glasses: false },
    { file: 'noah.svg', bg1: '#112E3C', bg2: '#06111B', accent: '#22D3EE', skin: '#B97E5B', hair: '#16161B', shirt: '#0369A1', style: 'curly', glasses: false },
    { file: 'ava.svg', bg1: '#1D2245', bg2: '#080E20', accent: '#00C8FF', skin: '#E6B190', hair: '#1A161A', shirt: '#2563EB', style: 'ponytail', glasses: false },
    { file: 'liam.svg', bg1: '#0D293E', bg2: '#050E1C', accent: '#008CFF', skin: '#F1C6AA', hair: '#3B2A20', shirt: '#0F172A', style: 'short', glasses: true },
    { file: 'marcus.svg', bg1: '#2B1520', bg2: '#0D0812', accent: '#EF4444', skin: '#CFA082', hair: '#1F1F24', shirt: '#334155', style: 'fade', glasses: false },
  ];

  for (const p of profiles) {
    const outPath = path.join(dir, p.file);
    if (fs.existsSync(outPath)) continue;

    const hairBack =
      p.style === 'long'
        ? `<path d="M32 52 C32 24, 88 24, 88 52 L92 92 L28 92 Z" fill="${p.hair}" />`
        : p.style === 'bob'
          ? `<path d="M31 52 C31 24, 89 24, 89 52 L89 78 L31 78 Z" fill="${p.hair}" />`
          : p.style === 'ponytail'
            ? `<circle cx="84" cy="48" r="13" fill="${p.hair}" /><path d="M33 50 C33 24, 87 24, 87 50 Z" fill="${p.hair}" />`
            : '';

    const hairTop =
      p.style === 'curly'
        ? `<path d="M34 46 C30 28, 46 20, 60 22 C74 20, 90 28, 86 46 C82 36, 70 33, 60 35 C50 33, 38 36, 34 46 Z" fill="${p.hair}" />`
        : `<path d="M35 47 C36 25, 84 25, 85 47 C78 36, 66 34, 56 36 C46 34, 39 39, 35 47 Z" fill="${p.hair}" />`;

    const glasses = p.glasses
      ? `<rect x="43" y="48" width="13" height="9" rx="3" fill="none" stroke="#94A3B8" stroke-width="1.8"/><rect x="64" y="48" width="13" height="9" rx="3" fill="none" stroke="#94A3B8" stroke-width="1.8"/><line x1="56" y1="52" x2="64" y2="52" stroke="#94A3B8" stroke-width="1.8"/>`
      : '';

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <defs>
    <radialGradient id="bg" cx="50%" cy="35%" r="70%">
      <stop offset="0%" stop-color="${p.bg1}"/>
      <stop offset="100%" stop-color="${p.bg2}"/>
    </radialGradient>
    <linearGradient id="shirt" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${p.shirt}"/>
      <stop offset="100%" stop-color="#0A192F"/>
    </linearGradient>
  </defs>
  <rect width="120" height="120" fill="url(#bg)"/>
  <circle cx="60" cy="54" r="38" fill="${p.accent}" opacity="0.12"/>
  ${hairBack}
  <path d="M22 120 C24 92, 42 84, 60 84 C78 84, 96 92, 98 120 Z" fill="url(#shirt)"/>
  <rect x="52" y="71" width="16" height="18" rx="7" fill="${p.skin}"/>
  <ellipse cx="60" cy="54" rx="21" ry="24" fill="${p.skin}"/>
  ${hairTop}
  <circle cx="50" cy="52" r="2.2" fill="#1E293B"/>
  <circle cx="70" cy="52" r="2.2" fill="#1E293B"/>
  <path d="M53 64 Q60 69 67 64" fill="none" stroke="#9F614A" stroke-width="2.2" stroke-linecap="round"/>
  ${glasses}
  <circle cx="60" cy="60" r="58" fill="none" stroke="${p.accent}" stroke-opacity="0.28" stroke-width="2"/>
</svg>`;
    fs.writeFileSync(outPath, svg, 'utf8');
  }
}
