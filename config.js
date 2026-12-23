/* ==========================================================================
   한입큐브 — 이유식 냉동 재료·큐브 기록 시스템 (baby-food-cube-tracker)
   사이트 설정 파일 · 이 파일만 고치면 사이트에 바로 반영됩니다. (빌드 없음)

   1) 사이트 주소 — siteUrl
   2) 쿠팡 파트너스 자리 — coupang
      - 링크를 아직 발급받지 않았으므로 enabled: false / url: '' 로 둡니다.
      - 꺼져 있으면 광고가 아니라 순수한 "보관 준비 체크" 팁 카드로만 보입니다.
      - 1팀/4팀이 단축 링크를 받으면 url 에 넣고 enabled: true 로 바꾸면
        같은 팁 카드 아래에 "보관 용품 살펴보기" 링크와 11px 대가성 문구가 붙습니다.
   3) 인쇄용 이유식 라벨·식단표 PDF 자리 — guide
      - 추후 상품이 나오면 url 을 넣고 enabled: true 로 바꿉니다.
      - 지금은 클릭되지 않는 "준비 중" 안내만 보입니다(showPlaceholder).
   ========================================================================== */

window.BABY_FOOD_CONFIG = {
  siteName: '한입큐브',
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

  /* 쿠팡 파트너스 자리 — 발급 전까지 비활성(순수 팁 카드만 표시) */
  coupang: {
    enabled: false,
    badge: '보관 준비 체크',
    title: '냉동실 이름표, 이렇게 준비해 보세요',
    lead: '큐브가 많아질수록 이름·날짜만 적어 둬도 꺼내는 순서가 쉬워져요.',
    tips: [
      '1회분(15~30g) 큐브로 소분하고, 냉동한 날짜를 꼭 적어요.',
      '칸이 보이는 밀폐 용기나 지퍼백을 쓰면 선입선출이 쉬워요.',
      '라벨은 유성 펜 또는 방수 이름표로 — 습기에 번지지 않게!',
      '개봉한 큐브는 해동 후 재냉동하지 말고 그날 다 먹여요.'
    ],
    ctaLabel: '보관 용품 살펴보기',
    url: '',
    disclosure: '이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.'
  },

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
