/**
 * (6차 A18) 안전·제도 안내 — 상태가 없는 부품이라 서버·브라우저 어디서나 그린다.
 *   NoScamCard   '청구이음은 이런 연락을 하지 않아요' (처음 화면·알림·도우미). 일반 원칙과 공공 신고 번호(112·1332)만 —
 *                특정 기관을 사칭한 사례 이름이나 피해 수치는 넣지 않는다(출처를 확인한 수치가 아니다)
 *   ACCOUNT_SCAM 받는 계좌 옆 한 줄 — '누가 계좌를 바꾸라고 하면 사기예요'
 *   ProxyGuide   가족 화면 '어르신이 직접 보내기 어려워지면' — 지정대리청구인 · 성년후견 · 우체국 창구 위임의 길만 알려 준다.
 *                제도 사실은 docs/SOURCES.md 8절(검색 요약)에 적힌 것만 쓰고, 확인하지 못한 것(실손보험 적용 여부)은 '확인 필요'로 적는다.
 *                청구이음이 대신 처리하지 않는다
 */

export const NO_SCAM_TITLE = "청구이음은 이런 연락을 하지 않아요";

/** 청구이음이 하지 않는 일 — 이런 연락이 오면 청구이음이 아니다 */
export const NO_SCAM_LINES: readonly string[] = [
  "문자·메신저로 링크를 보내 누르게 하거나, 앱을 새로 깔라고 하지 않아요.",
  "보험금을 받으려면 수수료나 세금을 먼저 내라고 하지 않아요.",
  "계좌 비밀번호·인증번호·신분증 사진을 달라고 하지 않아요.",
  "‘오늘 안 하면 보험금이 사라져요’라며 서두르게 하지 않아요.",
];

export const NO_SCAM_CALL = "이상하면 바로 전화를 끊고 112(경찰)나 1332(금융감독원)에 물어보세요.";

export const ACCOUNT_SCAM = "누가 계좌를 바꾸라고 하면 사기예요 — 전화를 끊고 112에 알려 주세요.";

export function NoScamCard({ id = "noscam" }: { id?: string }) {
  return (
    <section className="card safety-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="flat"><span aria-hidden>🛡️ </span>{NO_SCAM_TITLE}</h2>
      <ul className="safety-list">
        {NO_SCAM_LINES.map((l) => <li key={l}><span aria-hidden>✕ </span>{l}</li>)}
      </ul>
      <p className="safety-call"><strong>{NO_SCAM_CALL}</strong></p>
      <p className="muted">보험금은 언제나 본인 이름의 계좌로만 들어와요. 청구이음 알림에는 링크·전화번호·계좌번호를 넣지 않아요 — 청구이음을 직접 열어 확인하세요.</p>
    </section>
  );
}

/** 가족 화면: 어르신이 직접 보내기 어려워지면 — 길만 알려 준다 (docs/SOURCES.md 8절) */
export function ProxyGuide({ self = false }: { self?: boolean }) {
  return (
    <section className="card proxy-guide" aria-labelledby="proxy-h">
      <h2 id="proxy-h" className="flat"><span aria-hidden>🤝 </span>{self ? "내가 직접 보내기 어려워지면" : "어르신이 직접 보내기 어려워지면"}</h2>
      <p>
        청구이음에서 마지막 &lsquo;보내기&rsquo;는 언제나 본인이 해요. {self ? "아프거나 판단이 어려워져" : "어르신이 아프시거나 판단이 어려워져"} 직접 보내기 어려워지면 아래 길이 있어요.
        청구이음이 대신 처리하지는 않고, 어디에 물어보면 되는지만 알려 드려요.
      </p>
      <ol className="proxy-ways">
        <li>
          <strong>지정대리청구인</strong> — 미리 정해 둔 가족(배우자 또는 3촌 이내 친족, 2명까지)이 대신 청구하는 제도예요(지정대리청구서비스특약).
          가입한 보험에 지정돼 있는지 보험사에 먼저 확인해 보세요.
          {/* (6차 검증 O2) 조사 기록 F19(금감원 자료 2026-06-30 · SBS Biz 2026-06-29 — docs/SOURCES.md 8절)의 말 그대로: 보험금은 '수익자' 계좌로 */}
          <br /><span className="muted">2026년 7월 1일부터 &lsquo;무기명 대리청구인&rsquo;이 생겼어요: 배우자·직계존비속(부모·자녀 등)만 될 수 있고, 보험금은 보험금을 받는 분(수익자) 계좌로 들어가요.
            2026년 7월 1일 이후 새로 맺은 계약부터 적용돼요. 실손보험에도 적용되는지는 <strong>확인이 필요해요</strong>.</span>
        </li>
        <li>
          <strong>성년후견</strong> — 판단 능력이 크게 떨어지면 가정법원에 성년후견을 신청해, 정해진 후견인이 법률 일을 대신할 수 있어요.
          절차는 가정법원이나 법률 상담 창구에 물어보세요.
        </li>
        <li>
          <strong>우체국 창구 위임</strong> — 가족이 우체국 창구에서 대신 청구할 때는 위임장, 인감증명서 또는 본인서명사실확인서, 대리인 신분증이 필요해요.
          가기 전에 우체국보험에 필요한 서류를 꼭 다시 확인하세요.
        </li>
      </ol>
      {/* 어느 길이든 누구에게 지급되는지는 제도마다 달라 확인하지 못했다 — 청구이음(모의)의 규칙만 적는다 */}
      <p className="muted small-print">공식 안내를 검색으로 요약한 내용이에요(원문 대조 전 — 청구이음 모의 시연). 청구이음에서 보험금은 언제나 본인 이름의 계좌로 들어와요(모의).</p>
    </section>
  );
}
