/**
 * Voxara avatar definitions + hand-built SVG portrait generator.
 *
 * Each avatar is an original vector illustration with a small animation rig:
 *   .rig-head   – head group (bob / tilt)
 *   .rig-body   – shoulders + neck (breathing / emphasis)
 *   .rig-eyes   – eye group (blink via vertical scale)
 *   .rig-brow-l / .rig-brow-r – eyebrows
 *   .rig-blush  – cheek blush
 *   .rig-mouth  – mouth rig (cavity, clip, teeth, tongue, lips)
 *
 * All gradient / clip IDs are suffixed with a unique instance id so several
 * copies of the same avatar can live in one document without ID collisions.
 */

export type AvatarId = 'nova' | 'atlas' | 'mira' | 'kai';

export interface AvatarDef {
  id: AvatarId;
  name: string;
  role: string;
  description: string;
  recommendedVoice: string;
  accentA: string;
  accentB: string;
}

export const AVATARS: AvatarDef[] = [
  {
    id: 'nova',
    name: 'Nova',
    role: 'Warm storyteller',
    description: 'Friendly, expressive, and easy to listen to for long reads.',
    recommendedVoice: 'af_heart',
    accentA: '#ff9270',
    accentB: '#ffd166',
  },
  {
    id: 'atlas',
    name: 'Atlas',
    role: 'Calm narrator',
    description: 'Steady and thoughtful — great for documentaries and explainers.',
    recommendedVoice: 'am_michael',
    accentA: '#5eead4',
    accentB: '#60a5fa',
  },
  {
    id: 'mira',
    name: 'Mira',
    role: 'Bright presenter',
    description: 'Clear, polished, and upbeat for lessons and product tours.',
    recommendedVoice: 'bf_emma',
    accentA: '#f6a8df',
    accentB: '#c4b5fd',
  },
  {
    id: 'kai',
    name: 'Kai',
    role: 'Energetic host',
    description: 'Playful and lively for promos, shorts, and casual updates.',
    recommendedVoice: 'am_fenrir',
    accentA: '#b6ee66',
    accentB: '#34d399',
  },
];

export function getAvatar(id: string): AvatarDef {
  return AVATARS.find((a) => a.id === id) ?? AVATARS[0];
}

interface Palette {
  skinLight: string;
  skin: string;
  skinShadow: string;
  skinLine: string;
  lipTop: string;
  lipBottom: string;
  hairLight: string;
  hair: string;
  hairDark: string;
  hairShine: string;
  brow: string;
  irisTop: string;
  irisBottom: string;
  clothLight: string;
  cloth: string;
  clothDark: string;
  earring: string;
}

const PALETTES: Record<AvatarId, Palette> = {
  nova: {
    skinLight: '#cf9474',
    skin: '#a4684e',
    skinShadow: '#764637',
    skinLine: '#5c3328',
    lipTop: '#6e2f3c',
    lipBottom: '#9c4451',
    hairLight: '#4c306e',
    hair: '#2a1b44',
    hairDark: '#150d28',
    hairShine: '#9872c2',
    brow: '#23152f',
    irisTop: '#81503f',
    irisBottom: '#3a201b',
    clothLight: '#f08a69',
    cloth: '#ce5d44',
    clothDark: '#8a342c',
    earring: '#ffd166',
  },
  atlas: {
    skinLight: '#ebbd97',
    skin: '#c89068',
    skinShadow: '#976649',
    skinLine: '#744a35',
    lipTop: '#7b4a46',
    lipBottom: '#a76a63',
    hairLight: '#3f2b25',
    hair: '#251815',
    hairDark: '#120b0b',
    hairShine: '#725245',
    brow: '#1b1110',
    irisTop: '#4b82a8',
    irisBottom: '#24445f',
    clothLight: '#2f949d',
    cloth: '#1c666e',
    clothDark: '#0f3d45',
    earring: '#f0c873',
  },
  mira: {
    skinLight: '#ffe8d6',
    skin: '#f5c8a9',
    skinShadow: '#cf9b7e',
    skinLine: '#b07a60',
    lipTop: '#b64863',
    lipBottom: '#de6f88',
    hairLight: '#37407f',
    hair: '#1a1c42',
    hairDark: '#0b0c24',
    hairShine: '#7984d6',
    brow: '#191a3c',
    irisTop: '#5a3f8f',
    irisBottom: '#2a1a4a',
    clothLight: '#b47ff2',
    cloth: '#8756d8',
    clothDark: '#5a35a0',
    earring: '#fff6e8',
  },
  kai: {
    skinLight: '#f8d2ad',
    skin: '#dda57d',
    skinShadow: '#b07a59',
    skinLine: '#8d5e43',
    lipTop: '#8f4c42',
    lipBottom: '#bd6c5d',
    hairLight: '#75422a',
    hair: '#432518',
    hairDark: '#20110b',
    hairShine: '#b06a42',
    brow: '#2c1710',
    irisTop: '#4f7d4a',
    irisBottom: '#243f28',
    clothLight: '#329680',
    cloth: '#1d6a5b',
    clothDark: '#0f4239',
    earring: '#b6ee66',
  },
};

function defs(uid: string, p: Palette): string {
  return `
  <defs>
    <linearGradient id="skin-${uid}" x1="0.18" y1="0" x2="0.88" y2="1">
      <stop offset="0" stop-color="${p.skinLight}"/>
      <stop offset="0.56" stop-color="${p.skin}"/>
      <stop offset="1" stop-color="${p.skinShadow}"/>
    </linearGradient>
    <linearGradient id="hair-${uid}" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0" stop-color="${p.hairLight}"/>
      <stop offset="0.5" stop-color="${p.hair}"/>
      <stop offset="1" stop-color="${p.hairDark}"/>
    </linearGradient>
    <linearGradient id="cloth-${uid}" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0" stop-color="${p.clothLight}"/>
      <stop offset="0.55" stop-color="${p.cloth}"/>
      <stop offset="1" stop-color="${p.clothDark}"/>
    </linearGradient>
    <linearGradient id="iris-${uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${p.irisTop}"/>
      <stop offset="1" stop-color="${p.irisBottom}"/>
    </linearGradient>
    <radialGradient id="glow-${uid}" cx="0.5" cy="0.42" r="0.6">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.85"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="mclip-${uid}">
      <ellipse class="m-clip-shape" cx="0" cy="3.5" rx="20.5" ry="2.4"/>
    </clipPath>
  </defs>`;
}

/** Shared face features: ears, face, eyes, brows, nose, cheeks and mouth rig. */
function faceRig(uid: string, p: Palette, opts: { lashes?: boolean; freckles?: boolean } = {}): string {
  const lash = opts.lashes
    ? `<path d="M190 251 Q184 250 180 244" fill="none" stroke="${p.brow}" stroke-width="4" stroke-linecap="round"/>
       <path d="M330 252 Q336 250 340 244" fill="none" stroke="${p.brow}" stroke-width="4" stroke-linecap="round"/>`
    : '';
  const freckles = opts.freckles
    ? `<g fill="#9d6243" opacity="0.42">
         <circle cx="196" cy="290" r="1.8"/><circle cx="205" cy="295" r="1.5"/><circle cx="214" cy="288" r="1.7"/>
         <circle cx="224" cy="295" r="1.4"/><circle cx="313" cy="290" r="1.7"/><circle cx="322" cy="295" r="1.5"/>
         <circle cx="331" cy="289" r="1.6"/><circle cx="306" cy="296" r="1.4"/>
       </g>`
    : '';
  return `
    <!-- Ears -->
    <ellipse cx="140" cy="262" rx="20" ry="30" fill="${p.skin}"/>
    <ellipse cx="143" cy="263" rx="9" ry="16" fill="${p.skinShadow}" opacity="0.65"/>
    <ellipse cx="380" cy="262" rx="20" ry="30" fill="${p.skinShadow}"/>
    <ellipse cx="377" cy="263" rx="9" ry="16" fill="${p.skinLine}" opacity="0.55"/>

    <!-- Face -->
    <path d="M260 102 C330 102 376 154 378 236 C380 302 334 374 260 389 C186 374 140 302 142 236 C144 154 190 102 260 102 Z" fill="url(#skin-${uid})"/>
    <ellipse cx="238" cy="192" rx="84" ry="78" fill="url(#glow-${uid})" opacity="0.3"/>
    <path d="M378 238 C382 308 338 378 260 389 C324 375 360 322 362 254 C362 232 371 218 378 238 Z" fill="#2d1622" opacity="0.12"/>
    <path d="M142 238 C140 292 162 334 190 360 C160 340 142 300 142 238 Z" fill="#ffffff" opacity="0.1"/>

    <!-- Cheeks -->
    <ellipse class="rig-blush" cx="188" cy="300" rx="27" ry="13" fill="#ff6f6a" opacity="0.15"/>
    <ellipse class="rig-blush" cx="332" cy="300" rx="27" ry="13" fill="#ff6f6a" opacity="0.15"/>
    ${freckles}

    <!-- Eyebrows -->
    <path class="rig-brow rig-brow-l" d="M185 222 Q210 208 238 218" fill="none" stroke="${p.brow}" stroke-width="7" stroke-linecap="round"/>
    <path class="rig-brow rig-brow-r" d="M282 218 Q310 208 335 222" fill="none" stroke="${p.brow}" stroke-width="7" stroke-linecap="round"/>

    <!-- Eyes -->
    <g class="rig-eyes">
      <path d="M190 252 Q213 236 238 251 Q226 266 213 266 Q199 265 190 252 Z" fill="#fffaf4"/>
      <circle cx="215" cy="251" r="10.6" fill="url(#iris-${uid})"/>
      <circle cx="215" cy="251" r="5.1" fill="#120d1c"/>
      <circle cx="219" cy="247" r="3.1" fill="#ffffff" opacity="0.95"/>
      <circle cx="211" cy="255.5" r="1.7" fill="#ffffff" opacity="0.6"/>
      <path d="M189 252 Q213 235 239 251" fill="none" stroke="${p.brow}" stroke-width="5" stroke-linecap="round"/>
      <path d="M194 259 Q205 266 223 265" fill="none" stroke="${p.brow}" stroke-width="2" stroke-linecap="round" opacity="0.35"/>

      <path d="M282 251 Q307 236 330 252 Q321 265 307 266 Q294 266 282 251 Z" fill="#fffaf4"/>
      <circle cx="305" cy="251" r="10.6" fill="url(#iris-${uid})"/>
      <circle cx="305" cy="251" r="5.1" fill="#120d1c"/>
      <circle cx="309" cy="247" r="3.1" fill="#ffffff" opacity="0.95"/>
      <circle cx="301" cy="255.5" r="1.7" fill="#ffffff" opacity="0.6"/>
      <path d="M281 251 Q307 235 331 252" fill="none" stroke="${p.brow}" stroke-width="5" stroke-linecap="round"/>
      <path d="M297 265 Q315 266 326 259" fill="none" stroke="${p.brow}" stroke-width="2" stroke-linecap="round" opacity="0.35"/>
      ${lash}
    </g>

    <!-- Nose -->
    <path d="M258 262 C255 279 251 291 247 300 C251 306 261 308 268 303" fill="none" stroke="${p.skinLine}" stroke-width="3.2" stroke-linecap="round" opacity="0.62"/>
    <path d="M240 302 Q245 308 251 306" fill="none" stroke="${p.skinLine}" stroke-width="2.2" stroke-linecap="round" opacity="0.4"/>
    <ellipse cx="254" cy="292" rx="4" ry="14" fill="#ffffff" opacity="0.18"/>

    <!-- Mouth rig -->
    <g class="rig-mouth" transform="translate(260 336)">
      <ellipse class="m-cavity" cx="0" cy="3.5" rx="20.5" ry="2.4" fill="#37141f"/>
      <g clip-path="url(#mclip-${uid})">
        <ellipse class="m-tongue" cx="0" cy="15" rx="14" ry="7.5" fill="#d56d7a"/>
        <g class="m-teeth">
          <path d="M-15 -1 Q0 2.5 15 -1 L14 5.5 Q0 8 -14 5.5 Z" fill="#fffaf2"/>
        </g>
      </g>
      <path class="m-lip-top" d="M-27 -1 C-18 -7.5 -9 -8 -2.5 -4.6 C-0.8 -3.5 0.8 -3.5 2.5 -4.6 C9 -8 18 -7.5 27 -1 C17 1.6 8 2 0 2.2 C-8 2 -17 1.6 -27 -1 Z" fill="${p.lipTop}"/>
      <path class="m-lip-bottom" d="M-24 1.4 C-14 5 14 5 24 1.4 C19 8.4 10.5 13.4 0 13.4 C-10.5 13.4 -19 8.4 -24 1.4 Z" fill="${p.lipBottom}"/>
      <path class="m-lip-shine" d="M-10 8.6 Q0 11.2 10 8.6" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity="0.28"/>
    </g>`;
}

function glassesMarkup(p: Palette): string {
  return `
    <g fill="none" stroke="${p.earring}" stroke-width="3.6" stroke-linecap="round">
      <circle cx="214" cy="251" r="35" fill="rgba(255,255,255,0.06)"/>
      <circle cx="306" cy="251" r="35" fill="rgba(255,255,255,0.06)"/>
      <path d="M249 248 Q260 241 271 248"/>
      <path d="M179 247 L148 238"/>
      <path d="M341 247 L372 238"/>
    </g>
    <path d="M194 238 Q200 230 209 228" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" opacity="0.32"/>
    <path d="M286 238 Q292 230 301 228" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" opacity="0.32"/>`;
}

/* ==========================================================================
   Individual avatars — body first, then head group
   ========================================================================== */

function nova(uid: string, p: Palette): string {
  return `
    <g class="rig-body">
      <!-- Blazer -->
      <path d="M70 520 C80 432 176 394 260 392 C344 394 440 432 450 520 Z" fill="url(#cloth-${uid})"/>
      <path d="M222 396 L260 496 L298 396 C286 414 234 414 222 396 Z" fill="#f6e4d2"/>
      <path d="M220 396 L260 498 L204 478 L184 426 Z" fill="#f09473"/>
      <path d="M300 396 L260 498 L316 478 L336 426 Z" fill="#e27c5e"/>
      <path d="M184 426 L204 478 L191 520" fill="none" stroke="#8a342c" stroke-width="3" opacity="0.5"/>
      <path d="M336 426 L316 478 L329 520" fill="none" stroke="#8a342c" stroke-width="3" opacity="0.5"/>
      <path d="M110 470 C112 448 128 432 150 420" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.16" stroke-linecap="round"/>
      <path d="M384 446 C398 464 404 490 406 520" fill="none" stroke="#5e1f1a" stroke-width="3" opacity="0.28" stroke-linecap="round"/>
      <g fill="none" stroke="${p.earring}" stroke-width="3.2">
        <path d="M230 416 Q260 442 290 416"/>
        <circle cx="260" cy="440" r="4.5" fill="${p.earring}" stroke="none"/>
      </g>
      <!-- Neck -->
      <path d="M226 330 L226 404 Q260 432 294 404 L294 330 Z" fill="${p.skinShadow}"/>
      <path d="M226 330 Q260 374 294 330 L294 362 Q260 392 226 362 Z" fill="${p.skinLine}" opacity="0.3"/>
    </g>

    <g class="rig-head">
      <!-- Voluminous curly bob -->
      <path d="M118 334 C88 254 122 116 256 82 C388 76 438 198 406 330 C400 360 362 370 350 338 L360 242 C350 170 306 140 252 136 C198 144 160 190 160 264 L166 334 C160 366 126 364 118 334 Z" fill="url(#hair-${uid})"/>
      <g fill="url(#hair-${uid})">
        <circle cx="152" cy="160" r="42"/><circle cx="196" cy="116" r="44"/><circle cx="260" cy="98" r="46"/>
        <circle cx="322" cy="114" r="43"/><circle cx="362" cy="160" r="37"/><circle cx="132" cy="212" r="29"/>
        <circle cx="392" cy="220" r="27"/>
      </g>
      ${faceRig(uid, p, { lashes: true })}
      <!-- Sweeping fringe + curl highlights -->
      <path d="M260 128 C318 122 360 166 368 236 C352 208 322 186 286 174 C306 154 292 136 260 128 Z" fill="url(#hair-${uid})"/>
      <circle cx="160" cy="162" r="28" fill="url(#hair-${uid})"/>
      <circle cx="142" cy="200" r="22" fill="url(#hair-${uid})"/>
      <g fill="none" stroke="${p.hairShine}" stroke-width="4.5" stroke-linecap="round" opacity="0.45">
        <path d="M170 146 C178 132 190 124 204 120"/>
        <path d="M222 106 C236 96 250 92 264 92"/>
        <path d="M292 100 C310 104 324 114 336 128"/>
        <path d="M344 144 C354 156 360 170 364 184"/>
        <path d="M288 144 C314 154 336 174 348 202"/>
      </g>
      <!-- Gold hoop earrings -->
      <circle cx="136" cy="306" r="12" fill="none" stroke="${p.earring}" stroke-width="4"/>
      <circle cx="384" cy="306" r="12" fill="none" stroke="${p.earring}" stroke-width="4"/>
      <circle cx="140" cy="288" r="4" fill="${p.earring}"/>
      <circle cx="380" cy="288" r="4" fill="${p.earring}"/>
    </g>`;
}

function atlas(uid: string, p: Palette): string {
  return `
    <g class="rig-body">
      <!-- Teal crew-neck sweater over a white tee -->
      <path d="M66 520 C78 434 172 396 260 392 C348 396 442 434 454 520 Z" fill="url(#cloth-${uid})"/>
      <path d="M212 398 L260 462 L308 398 L292 390 L260 436 L228 390 Z" fill="#f4efe6"/>
      <path d="M208 400 C228 438 292 438 312 400" fill="none" stroke="#0c3138" stroke-width="9" stroke-linecap="round" opacity="0.55"/>
      <path d="M208 400 C228 438 292 438 312 400" fill="none" stroke="#3aa1a9" stroke-width="3.4" stroke-linecap="round" opacity="0.6"/>
      <path d="M90 488 C100 452 132 428 166 414" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.14" stroke-linecap="round"/>
      <path d="M360 420 C392 438 414 468 420 506" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.1" stroke-linecap="round"/>
      <g stroke="#0d3b42" stroke-width="2" opacity="0.28" fill="none">
        <path d="M96 486 L92 520"/><path d="M424 486 L430 520"/><path d="M260 474 L260 520"/>
      </g>
      <!-- Neck -->
      <path d="M222 328 L222 406 Q260 434 298 406 L298 328 Z" fill="${p.skinShadow}"/>
      <path d="M222 328 Q260 374 298 328 L298 360 Q260 392 222 360 Z" fill="${p.skinLine}" opacity="0.32"/>
    </g>

    <g class="rig-head">
      <!-- Short side hair -->
      <path d="M142 246 C130 158 184 94 260 92 C340 92 392 158 378 246 L378 286 L358 286 L356 214 L164 214 L162 286 L142 286 Z" fill="url(#hair-${uid})"/>
      ${faceRig(uid, p, {})}
      <!-- Cropped top with a soft fade -->
      <path d="M146 236 C136 148 190 94 260 92 C334 94 388 148 376 238 C368 200 350 172 318 158 C278 140 228 144 190 170 C166 186 152 208 146 236 Z" fill="url(#hair-${uid})"/>
      <path d="M160 190 C172 164 194 144 222 132" fill="none" stroke="${p.hairShine}" stroke-width="4.5" stroke-linecap="round" opacity="0.38"/>
      <path d="M300 130 C322 140 340 156 350 176" fill="none" stroke="${p.hairShine}" stroke-width="4" stroke-linecap="round" opacity="0.3"/>
      <path d="M148 238 C144 258 144 280 148 300 L164 300 L166 242 Z" fill="${p.hair}" opacity="0.94"/>
      <path d="M372 238 C376 258 376 280 372 300 L356 300 L354 242 Z" fill="${p.hair}" opacity="0.94"/>

      <!-- Full beard with a mouth cut-out -->
      <path fill-rule="evenodd" d="M150 268 C154 350 202 408 260 412 C318 408 366 350 370 268 C358 306 332 324 302 330 C308 342 304 356 292 362 C316 366 328 384 316 398 C302 410 280 408 260 396 C240 408 218 410 204 398 C192 384 204 366 228 362 C216 356 212 342 218 330 C188 324 162 306 150 268 Z M224 334 C224 318 296 318 296 334 C300 356 282 368 260 368 C238 368 220 356 224 334 Z" fill="url(#hair-${uid})"/>
      <path d="M198 356 C204 370 216 380 232 384" fill="none" stroke="${p.hairShine}" stroke-width="3.4" stroke-linecap="round" opacity="0.32"/>
      <path d="M288 384 C304 380 316 370 322 356" fill="none" stroke="${p.hairShine}" stroke-width="3.4" stroke-linecap="round" opacity="0.22"/>
      <!-- Moustache -->
      <path d="M220 331 C233 319 250 322 260 329 C270 322 287 319 300 331 C286 334 272 334 260 331 C248 334 234 334 220 331 Z" fill="${p.hair}"/>
      ${glassesMarkup(p)}
    </g>`;
}

function mira(uid: string, p: Palette): string {
  return `
    <g class="rig-body">
      <!-- Lilac blouse with a white collar -->
      <path d="M74 520 C84 434 176 396 260 392 C344 396 436 434 446 520 Z" fill="url(#cloth-${uid})"/>
      <path d="M216 398 C222 410 234 418 244 422 L260 446 L276 422 C286 418 298 410 304 398 C288 414 232 414 216 398 Z" fill="#ffffff"/>
      <path d="M246 424 Q260 438 274 424" fill="none" stroke="#d9c9f5" stroke-width="2.2"/>
      <circle cx="260" cy="440" r="9" fill="none" stroke="${p.earring}" stroke-width="3.2"/>
      <circle cx="260" cy="440" r="3" fill="${p.earring}"/>
      <path d="M102 486 C112 454 140 432 170 418" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.2" stroke-linecap="round"/>
      <path d="M362 420 C388 438 408 464 416 498" fill="none" stroke="#3c2174" stroke-width="3" opacity="0.22" stroke-linecap="round"/>
      <g fill="#ffffff" opacity="0.5">
        <circle cx="140" cy="500" r="2.4"/><circle cx="156" cy="472" r="2"/><circle cx="376" cy="486" r="2.2"/>
      </g>
      <!-- Neck -->
      <path d="M230 334 L230 406 Q260 430 290 406 L290 334 Z" fill="${p.skinShadow}"/>
      <path d="M230 334 Q260 376 290 334 L290 364 Q260 392 230 364 Z" fill="${p.skinLine}" opacity="0.26"/>
    </g>

    <g class="rig-head">
      <!-- Top bun -->
      <circle cx="260" cy="72" r="49" fill="url(#hair-${uid})"/>
      <path d="M236 42 C244 30 262 26 278 32" fill="none" stroke="${p.hairShine}" stroke-width="4.5" stroke-linecap="round" opacity="0.45"/>
      <path d="M226 62 C230 84 232 102 230 116" fill="none" stroke="${p.hairShine}" stroke-width="3.5" stroke-linecap="round" opacity="0.32"/>
      <path d="M294 58 C298 78 296 98 292 114" fill="none" stroke="${p.hairDark}" stroke-width="4" stroke-linecap="round" opacity="0.4"/>
      <!-- Side hair -->
      <path d="M142 248 C128 156 186 94 260 92 C336 94 394 156 378 248 L376 340 C368 356 350 350 346 330 L350 240 L170 240 L174 330 C170 350 152 356 144 340 Z" fill="url(#hair-${uid})"/>
      ${faceRig(uid, p, { lashes: true })}
      <!-- Side-swept fringe + face-framing strands -->
      <path d="M146 240 C140 152 194 102 260 102 C326 102 380 152 374 240 C364 204 344 180 318 170 C292 186 236 192 192 178 C170 190 154 210 146 240 Z" fill="url(#hair-${uid})"/>
      <path d="M174 190 C188 160 214 134 246 120" fill="none" stroke="${p.hairShine}" stroke-width="4.5" stroke-linecap="round" opacity="0.45"/>
      <path d="M282 124 C312 134 338 156 352 186" fill="none" stroke="${p.hairShine}" stroke-width="4" stroke-linecap="round" opacity="0.34"/>
      <path d="M150 212 C140 268 148 322 170 362 C152 332 142 278 148 226 Z" fill="url(#hair-${uid})"/>
      <path d="M370 212 C380 268 372 322 350 362 C368 332 378 278 372 226 Z" fill="url(#hair-${uid})"/>
      <!-- Pearl earrings -->
      <circle cx="136" cy="304" r="8" fill="#fff7ec"/>
      <circle cx="133" cy="301" r="2.6" fill="#ffffff"/>
      <circle cx="384" cy="304" r="8" fill="#fff7ec"/>
      <circle cx="381" cy="301" r="2.6" fill="#ffffff"/>
    </g>`;
}

function kai(uid: string, p: Palette): string {
  return `
    <g class="rig-body">
      <!-- Teal hoodie -->
      <path d="M66 520 C78 432 174 394 260 392 C346 394 442 432 454 520 Z" fill="url(#cloth-${uid})"/>
      <path d="M190 402 C212 448 308 448 330 402 C324 430 294 454 260 454 C226 454 196 430 190 402 Z" fill="#0d3b33" opacity="0.75"/>
      <path d="M190 402 C212 448 308 448 330 402" fill="none" stroke="#45b59e" stroke-width="4" stroke-linecap="round" opacity="0.65"/>
      <path d="M236 438 C232 462 232 490 236 514" fill="none" stroke="#f5f1e8" stroke-width="5" stroke-linecap="round"/>
      <path d="M284 438 C288 462 288 490 284 514" fill="none" stroke="#f5f1e8" stroke-width="5" stroke-linecap="round"/>
      <rect x="231" y="508" width="10" height="16" rx="4" fill="#b6ee66"/>
      <rect x="279" y="508" width="10" height="16" rx="4" fill="#b6ee66"/>
      <path d="M108 470 C118 446 138 430 160 418" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.16" stroke-linecap="round"/>
      <!-- Neck -->
      <path d="M224 330 L224 408 Q260 436 296 408 L296 330 Z" fill="${p.skinShadow}"/>
      <path d="M224 330 Q260 374 296 330 L296 360 Q260 392 224 360 Z" fill="${p.skinLine}" opacity="0.3"/>
      <!-- Headphones resting around the neck -->
      <path d="M174 432 C178 500 342 500 346 432" fill="none" stroke="#232b46" stroke-width="17" stroke-linecap="round"/>
      <path d="M174 432 C178 500 342 500 346 432" fill="none" stroke="#3b4869" stroke-width="9" stroke-linecap="round"/>
      <g transform="rotate(-12 182 428)">
        <rect x="154" y="388" width="56" height="80" rx="24" fill="#232b46"/>
        <rect x="161" y="396" width="42" height="64" rx="19" fill="#b6ee66"/>
        <rect x="169" y="406" width="26" height="44" rx="12" fill="#8fce3f"/>
        <circle cx="182" cy="428" r="7" fill="#1c2a22" opacity="0.55"/>
      </g>
      <g transform="rotate(12 338 428)">
        <rect x="310" y="388" width="56" height="80" rx="24" fill="#232b46"/>
        <rect x="317" y="396" width="42" height="64" rx="19" fill="#b6ee66"/>
        <rect x="325" y="406" width="26" height="44" rx="12" fill="#8fce3f"/>
        <circle cx="338" cy="428" r="7" fill="#1c2a22" opacity="0.55"/>
      </g>
    </g>

    <g class="rig-head">
      <!-- Back curls -->
      <g fill="url(#hair-${uid})">
        <circle cx="164" cy="176" r="36"/><circle cx="356" cy="176" r="36"/><circle cx="206" cy="122" r="40"/>
        <circle cx="314" cy="122" r="40"/><circle cx="260" cy="102" r="44"/><circle cx="148" cy="224" r="24"/>
        <circle cx="372" cy="224" r="24"/>
      </g>
      ${faceRig(uid, p, { freckles: true })}
      <!-- Curly fringe -->
      <g fill="url(#hair-${uid})">
        <circle cx="176" cy="164" r="36"/><circle cx="214" cy="128" r="38"/><circle cx="260" cy="112" r="40"/>
        <circle cx="306" cy="126" r="38"/><circle cx="344" cy="162" r="36"/><circle cx="160" cy="204" r="22"/>
        <circle cx="360" cy="204" r="22"/>
      </g>
      <g fill="none" stroke="${p.hairShine}" stroke-width="4.5" stroke-linecap="round" opacity="0.5">
        <path d="M190 146 C198 134 208 126 222 120"/>
        <path d="M232 112 C244 102 258 98 272 98"/>
        <path d="M292 108 C306 112 318 120 328 132"/>
        <path d="M342 150 C352 160 358 174 360 186"/>
      </g>
    </g>`;
}

const BUILDERS: Record<AvatarId, (uid: string, p: Palette) => string> = {
  nova,
  atlas,
  mira,
  kai,
};

let instanceCounter = 0;

export interface AvatarRenderOptions {
  /** Crop tightly around the head (used for the picker thumbnails). */
  thumb?: boolean;
  /** Whether to include the floating enter animation class. */
  enter?: boolean;
  /** Accessible label; omit for decorative copies. */
  label?: string;
}

export function renderAvatarSvg(id: AvatarId, options: AvatarRenderOptions = {}): string {
  const palette = PALETTES[id];
  const uid = `${id}${++instanceCounter}`;
  const viewBox = options.thumb ? '100 28 320 320' : '0 0 520 520';
  const aria = options.label
    ? `role="img" aria-label="${options.label}"`
    : 'aria-hidden="true" focusable="false"';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" preserveAspectRatio="xMidYMid meet" class="rig-avatar${options.enter ? ' avatar-enter' : ''}" data-avatar="${id}" ${aria}>
    ${defs(uid, palette)}
    <ellipse cx="260" cy="512" rx="170" ry="18" fill="#050611" opacity="0.28"/>
    ${BUILDERS[id](uid, palette)}
  </svg>`;
}
