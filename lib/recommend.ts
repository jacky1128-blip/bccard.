// 코드로 하는 후보 고르기: 영업시간 · 혼잡 · 못 먹는 거 · 거리 + 상황별 가산점 → 상위 N
// AI는 여기서 고른 가게의 "이유"만 쓰고, 가게 선택은 항상 이 규칙이 함.
import type { EatplItem } from '@/types/eatpl';
import type { Mode } from '@/types/group';
import { timeBucket, toMinutes } from './time';
import { buildTags, isAllDay, likelyOpenAt, UNSURE_CLOSE, UNSURE_OPEN } from './view';

// 한 끼 서비스라 식사가 아닌 업종은 뺌 (순위 화면 업종 필터에서 '카페'처럼 직접 고른 경우만 예외 · rankForMode)
const NOT_MEAL = /카페|커피|디저트|베이커리|제과|빵|아이스크림|빙수|음료|주스|차 ?전문|떡집|편의점|도넛|와플|케이크|마카롱/;

// 회식·모임: 여럿이 앉아 오래 먹는 업종은 앞으로, 혼자 빨리 먹는 업종은 뺌 (업종 이름만으로 판단)
// 잇플 '회식 적합'(empyVsitYn)은 동네당 몇 곳뿐이고 분식집에도 붙어 있어서 업종 규칙과 같이 씀
// '백반/한정식'·'찜/탕/찌개'(국밥·순두부 포함)·'기타한식'은 섞여 있어서 앞으로 올리지도 빼지도 않음
export const PARTY_FIT = /고기구이|곱창|막창|족발|보쌈|전골|샤브|횟집|해산물|해물|중식|이자카야|호프|주점|바\(bar\)|뷔페|이탈리아|스시|초밥|오리|양고기|닭갈비|치킨|정육식당/;
export const PARTY_NO = /버거|피자|김밥|분식|떡볶이|샌드위치|토스트|도시락|죽|샐러드|브런치|돈가스|돈까스|라멘|국수|면\/만두|마라탕|식품소매|패스트푸드/;
const partyFit = (it: EatplItem) => PARTY_FIT.test(it.merTpbuzNm ?? '');
const partyNo = (it: EatplItem) => PARTY_NO.test(it.merTpbuzNm ?? '');

// 잇플 매출 순위는 BC카드 결제 기준이라 50~60대 단골 가게(국밥·감자탕 등)가 위로 쏠림.
// 서비스 사용자는 20~30대 → 주요 고객층 1~3위로 순위만 조정 (화면에는 연령을 안 보여줌)
// 2: 1위가 20·30대 / 1: 2~3위에 20·30대 / 0: 그 밖 / -1: 1~3위가 모두 50대 이상
const YOUNG = /^(20|30)대/;
const OLD = /^(50|60)대/;
export function youthFit(it: EatplItem): number {
  const rk = it.vistCstmrRnkList;
  const list = [rk?.rk01, rk?.rk02, rk?.rk03].filter((x): x is string => !!x);
  if (!list.length) return 0;
  if (YOUNG.test(list[0])) return 2;
  if (list.some((x) => YOUNG.test(x))) return 1;
  return list.every((x) => OLD.test(x)) ? -1 : 0;
}

// 못 먹는 거 → 빼는 업종 (업종 이름만으로 판단, 메뉴 정보는 없음)
export const CANT_RULES: Record<string, RegExp> = {
  '매운 거': /마라|떡볶이|낙지|쭈꾸미|주꾸미|짬뽕|닭발|불닭|매운|훠궈|찜닭|김치찜|아구찜|아귀찜/,
  해산물: /횟집|생선회|^회$|스시|초밥|해산물|해물|조개|생선|수산|대게|킹크랩|굴|낙지|오징어|아구|아귀|복어|장어|참치|쭈꾸미|주꾸미|새우|게장|매운탕|물회/,
  '술 못 마심': /주점|주류|호프|이자카야|포차|술집|와인|맥주|막걸리|칵테일|^바$|^바\(bar\)$|펍|요리주점/,
};

export type PickOptions = {
  mode: Mode;
  at?: number;            // 기준 시각(분). 없으면 시간 조건 없이
  day?: string;           // 기준 요일 '금'
  cantEat?: string[];
  limit?: number;
  maxWalk?: number;       // 도보 분 상한
  after?: boolean;        // 경기·공연 끝나고: 기준 시각 이후 1시간 이상 영업해야 함
  stayMin?: number;       // 기준 시각 이후 최소 이만큼 더 영업해야 함 (도착하자마자 닫는 곳 제외)
  now?: boolean;          // 기준 시각이 지금인지 (태그 "지금은" / "그 시간은")
  localOnly?: boolean;    // 동네맛집(loclPrsnPpltYn)만 (여행 "현지인 맛집")
};

const closeAfter = (it: EatplItem, at: number, minutes: number) => {
  // 하루 종일 결제 기록 = 실제 영업시간 모름 → 06~22시 영업으로 보수적으로
  const unsure = isAllDay(it.srtTime, it.endTime);
  const s = unsure ? UNSURE_OPEN : toMinutes(it.srtTime);
  const e = unsure ? UNSURE_CLOSE : toMinutes(it.endTime);
  if (s == null || e == null) return false;
  const end = e <= s ? e + 1440 : e;            // 자정 넘김
  const now = at < s && e <= s ? at + 1440 : at; // 새벽 시간대
  return end - now >= minutes;
};

export const isBusyAt = (it: EatplItem, at?: number, day?: string) =>
  at != null && !!it.congestionTizn && it.congestionTizn === timeBucket(at) && (!day || !it.congestionDwk || it.congestionDwk === day);

export function passes(it: EatplItem, o: PickOptions) {
  const cat = it.merTpbuzNm ?? '';
  if (NOT_MEAL.test(cat)) return false;
  for (const c of o.cantEat ?? []) if (CANT_RULES[c]?.test(cat)) return false;
  if (o.day && it.hldyDwk?.includes(o.day)) return false;
  if (o.at != null && likelyOpenAt(it.srtTime, it.endTime, o.at) === false) return false;
  if (o.after && o.at != null && !closeAfter(it, o.at, 60)) return false;
  if (o.stayMin && o.at != null && !closeAfter(it, o.at, o.stayMin)) return false;
  if (o.maxWalk != null && (it._walkMin ?? 0) > o.maxWalk) return false;
  if (o.localOnly && it.loclPrsnPpltYn !== true) return false;
  return true;
}

// 점수가 낮을수록 위. 기본은 잇플 매출 순위(응답 순서), 상황별로 가감
function score(it: EatplItem, idx: number, o: PickOptions) {
  let s = idx;
  const walk = it._walkMin ?? 10;
  if (walk > 10) s += Math.ceil((walk - 10) / 5) * 3;
  if (isBusyAt(it, o.at, o.day)) s += 5;
  s -= youthFit(it) * 6; // 20·30대 1위 -12 · 2~3위 -6 · 모두 50대 이상 +6
  if (o.mode === 'party') {
    if (partyFit(it)) s -= 10;
    if (it.empyVsitYn && !partyNo(it)) s -= 8;
  }
  if ((o.mode === 'travel' || o.mode === 'meal') && it.loclPrsnPpltYn) s -= 6;
  // 오늘 밥 한 끼 · 낮 시간은 술집을 뒤로 (다른 후보가 없으면 그래도 나옴)
  if ((o.mode === 'meal' || (o.at != null && o.at < 17 * 60 && o.mode !== 'party')) && CANT_RULES['술 못 마심'].test(it.merTpbuzNm ?? '')) s += 10;
  if (o.mode === 'event' && o.at != null && closeAfter(it, o.at, 180)) s -= 4;
  return s;
}

export function pickCandidates(items: EatplItem[], o: PickOptions): EatplItem[] {
  const limit = o.limit ?? 3;
  const ok = items
    .map((it, idx) => ({ it, idx }))
    .filter(({ it }) => passes(it, o))
    .sort((a, b) => score(a.it, a.idx, o) - score(b.it, b.idx, o));
  // 회식·모임은 버거·김밥 같은 곳을 빼되, 그것밖에 없으면 모자란 만큼만 채움
  const picked = o.mode === 'party' ? [...ok.filter((x) => !partyNo(x.it)), ...ok.filter((x) => partyNo(x.it))] : ok;
  return picked
    .slice(0, limit)
    .map(({ it }) => ({ ...it, _tags: buildTags(it, { ...o, peers: items }) }));
}

/* ---------- 규칙 기반 이유 (잇플 필드만 사용 · 태그는 lib/view.ts buildTags) ---------- */

const pct = (n?: number) => (n == null ? undefined : `${n}%`);

// 받침 있으면 '이에요', 없으면 '예요' (점심이에요 · 심야예요)
const iEyo = (w: string) => {
  const c = w.charCodeAt(w.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 !== 0 ? '이에요' : '예요';
};

export function ruleReason(it: EatplItem, o: { mode: Mode; at?: number; day?: string; area?: string }): string {
  const parts: string[] = [];
  const cat = it.merTpbuzNm ? `${it.merTpbuzNm} ` : '';
  if (it.ccgSaleRnk != null) parts.push(`${o.area ? `${o.area} ` : ''}${cat}결제 지역 상위 ${pct(it.ccgSaleRnk)}예요.`);
  if (o.mode === 'party' && it.empyVsitYn) parts.push('회식 적합으로 분류된 곳이에요.');
  else if (it.loclPrsnPpltYn && (o.mode === 'travel' || o.mode === 'meal')) parts.push('잇플에서 동네맛집으로 분류된 곳이에요.');
  if (o.at != null && it.congestionTizn) {
    // 잇플의 '가장 붐비는 요일·시간대'(최근 1개월 결제 기준)만 말함. 실시간 혼잡처럼 말하지 않음
    parts.push(
      it.congestionTizn === timeBucket(o.at)
        ? `결제가 가장 몰리는 시간대가 ${it.congestionTizn}${iEyo(it.congestionTizn)}.`
        : `결제가 가장 몰리는 때는 ${it.congestionDwk ? `${it.congestionDwk}요일 ` : ''}${it.congestionTizn}${iEyo(it.congestionTizn)}.`,
    );
  }
  return parts.slice(0, 3).join(' ');
}

/* ---------- 순위 화면용: 응답 하나로 상황 4개 목록 ---------- */

// genre: 순위 화면에서 고른 업종. 잇플이 이미 그 업종만 돌려주므로 카페처럼 식사가 아닌 업종도 빼지 않음
export function rankForMode(items: EatplItem[], mode: Mode, o: { at?: number; day?: string; limit?: number; now?: boolean; genre?: string } = {}): EatplItem[] {
  const base = o.genre ? items : items.filter((it) => !NOT_MEAL.test(it.merTpbuzNm ?? ''));
  const sorted = [...base].sort((a, b) => {
    const boost = (it: EatplItem) =>
      // 회식·모임: 회식 업종 > 잇플 회식 적합 > 그 밖 > 버거·김밥 같은 곳
      (mode === 'party' ? (partyNo(it) ? 3 : (partyFit(it) ? -2 : 0) + (it.empyVsitYn ? -1 : 0)) : 0) +
      ((mode === 'travel' || mode === 'meal') && it.loclPrsnPpltYn ? -1 : 0) +
      (mode === 'event' && !isAllDay(it.srtTime, it.endTime) && (toMinutes(it.endTime) ?? 0) <= (toMinutes(it.srtTime) ?? 0) ? -1 : 0) +
      // 오늘 밥 한 끼 · 여행은 술집·주류판매점을 뒤로 (식사 목록이라서)
      ((mode === 'meal' || mode === 'travel') && CANT_RULES['술 못 마심'].test(it.merTpbuzNm ?? '') ? 2 : 0) -
      // 20·30대가 많이 가는 곳을 앞으로, 1~3위가 모두 50대 이상이면 뒤로
      youthFit(it);
    return boost(a) - boost(b); // 같은 그룹 안에서는 원래 매출 순서 유지 (stable sort)
  });
  return sorted.slice(0, o.limit ?? 10).map((it) => ({ ...it, _tags: buildTags(it, { mode, at: o.at, day: o.day, now: o.now, peers: items }), _reason: ruleReason(it, { mode, at: o.at, day: o.day }), _reasonBy: 'rule' as const }));
}
