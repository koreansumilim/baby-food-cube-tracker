/* ==========================================================================
   한입보드 — 이유식 냉동 재료·큐브 기록 시스템 (baby-food-cube-tracker)
   사이트 설정 파일 · 이 파일만 고치면 사이트에 바로 반영됩니다. (빌드 없음)

   1) 사이트 주소 — siteUrl
   2) 쿠팡 파트너스 '이유식 준비물 체크리스트' — coupang · coupangItems
      - coupang.enabled: true 이고 각 항목 url 이 있으면, 그 항목에
        "살펴보기 →" 링크(rel="sponsored noopener")가 붙습니다.
      - 링크가 하나도 없으면 광고가 아니라 순수한 "보관 준비 체크" 팁 카드로만 보입니다.
      - 대가성 문구(.ad-disclosure)는 링크가 표시될 때 카드 하단에 11px 회색으로 붙습니다.
   3) 인쇄용 이유식 라벨·식단표 PDF 자리 — guide
      - 추후 상품이 나오면 url 을 넣고 enabled: true 로 바꿉니다.
      - 지금은 클릭되지 않는 "준비 중" 안내만 보입니다(showPlaceholder).
   ========================================================================== */

window.BABY_FOOD_CONFIG = {
  siteName: '한입보드',
  siteTagline: '이유식 냉동 재료·큐브 기록 시스템',
  siteUrl: 'https://koreansumilim.github.io/baby-food-cube-tracker/',
  storageKey: 'hanipcube.v1.state',

  /* 보관 기한 기준 선택지 (보호자가 화면에서 직접 고름) */
  shelfLife: {
    defaultMode: 'cdc7',
    options: [
      { mode: 'cdc7', label: '질병관리청 7일 권장', days: 7 },
      { mode: 'home14', label: '가정용 14일', days: 14 }
    ]
  },

  /* 쿠팡 파트너스 '이유식 준비물 체크리스트' — 용기 · 조리도구 · 라벨 3종 */
  coupang: {
    enabled: true,
    badge: '보관 준비 체크',
    title: '이유식 준비물 체크리스트',
    lead: '큐브가 많아질수록 이름·날짜만 적어 둬도 꺼내는 순서가 쉬워져요. 준비물 세 가지만 미리 챙겨 두세요.',
    footerTip: '개봉한 큐브는 해동 후 재냉동하지 말고 그날 다 먹여요.',
    ctaLabel: '살펴보기',
    disclosure: '이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.'
  },

  /* 준비 체크리스트 3종 — url 이 있는 항목만 링크로 연결됩니다 */
  coupangItems: [
    {
      id: 'container',
      slot: '용기',
      emoji: '🧊',
      title: '퍼기 이중 밀폐 슬림 멀티 실리콘 이유식 큐브 4구 (200ml, 웜그레이, 2개)',
      note: '15,920원 · 상품평 7,981 — 1회분씩 얼리고 칸마다 톡톡 눌러 꺼내는 이중 밀폐 실리콘 큐브예요.',
      ctaLabel: '큐브 트레이 살펴보기',
      productNo: '8750130042',
      url: 'https://link.coupang.com/a/jJtb9Hmwp2'
    },
    {
      id: 'tool',
      slot: '조리도구',
      emoji: '🥄',
      title: '매직쉐프 이유식 미니 믹서기 초고속 블렌더 (MBL-Q3000B)',
      note: '56,510원 · 상품평 323 — 소량을 곱게 갈기 좋은 이유식 전용 미니 블렌더예요.',
      ctaLabel: '미니 블렌더 살펴보기',
      productNo: '8943333291',
      url: 'https://link.coupang.com/a/jJtfak257I'
    },
    {
      id: 'label',
      slot: '라벨',
      emoji: '🏷️',
      title: '방수 냉장고 라벨지 100개 + 네임펜 3개 (1세트)',
      note: '8,300원 · 상품평 597 — 냉동실 습기에 번지지 않는 방수 라벨에 재료와 냉동한 날을 적어 두면 선입선출이 쉬워요.',
      ctaLabel: '라벨 스티커 살펴보기',
      productNo: '2022405617',
      url: 'https://link.coupang.com/a/jJthjBq4hE'
    }
  ],

  /* 인쇄용 이유식 라벨·식단표 PDF 자리 — 준비 전 */
  guide: {
    enabled: false,
    showPlaceholder: true,
    badge: '인쇄 자료',
    title: '인쇄용 이유식 라벨·식단표 PDF',
    description: '냉동실 큐브에 붙이는 이름표와 한 주 식단표를 종이로 인쇄해 쓰는 PDF예요.',
    placeholderNote: '인쇄용 라벨·식단표 PDF 준비 중',
    url: '',
    ctaLabel: '인쇄 PDF 살펴보기',
    rel: 'noopener'
  }
};
