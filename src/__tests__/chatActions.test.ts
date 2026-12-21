import { describe, expect, test } from 'vitest';
import { SAMPLE_CASES } from '../data/seedCases';
import type { ChatMessage, CustomRule } from '../types/adr';
import {
  buildAmbiguousChatChoice,
  extractChatEmrCandidate,
  extractMeddraFollowupTerms,
  extractMeddraLookupTerms,
  hasExplicitEdgeQuestion,
  isMeddraFollowupRequest,
  isMeddraLookupRequest,
  isMeddraTopic,
  messagesBeforeEditedRequest,
  parseChatRuleCommand,
  parseInProgressScopeNarrow,
  parseProposalFollowup,
  resolveLocalChatAction,
  resolveMeddraFollowUp,
} from '../domain/chatActions';
import { resolveRuleRemainingScope } from '../workspace/ai/chatRuleCommand';
import { meddraTopicForRequest } from '../domain/meddraChatBoundary';

const rules: CustomRule[] = [
  { id: 'active-1', text: '검토의견은 존댓말로 쓴다.', enabled: true },
  { id: 'active-2', text: '중복 설명은 생략한다.', enabled: true },
  { id: 'disabled', text: '영문 약어를 먼저 쓴다.', enabled: false },
];

describe('local chat actions', () => {
  test('offers concrete local choices only when a cleanup request has no clear destination', () => {
    const prompt = buildAmbiguousChatChoice('이거 정리해줘.', ['파일: synthetic.txt']);

    expect(prompt?.question).toBe('어디에 쓸 내용으로 정리할까요?');
    expect(prompt?.attachmentLabels).toEqual(['파일: synthetic.txt']);
    expect(prompt?.options.map((option) => option.label)).toEqual([
      '채팅에서 세 줄로 요약',
      '현재 보고서의 본문 초안 제안',
      '직접 입력',
    ]);
    expect(prompt?.options[0].request).toBe(
      '현재 보고서와 첨부 내용을 채팅에서 세 줄로 요약해줘. 보고서와 규칙은 수정하지 마.'
    );
    expect(prompt?.options[1].request).toBe(
      '현재 보고서를 바탕으로 본문 초안을 채팅에 제안해줘. 보고서는 수정하지 마.'
    );
    expect(prompt?.options[2]).toMatchObject({ id: 'custom', label: '직접 입력' });
    expect(prompt?.options[2].request).toBeUndefined();

    expect(buildAmbiguousChatChoice('빈칸만 알려줘.')).toBeNull();
    expect(buildAmbiguousChatChoice('현재 보고서를 세 줄로 요약해줘.')).toBeNull();
  });

  test('builds an edited conversation copy from messages before the edited request only', () => {
    const messages: ChatMessage[] = [
      { id: 'u1', sender: 'user', text: '첫 요청', meta: '' },
      { id: 'u2', sender: 'user', text: '수정할 요청', meta: '' },
      { id: 'a2', sender: 'ai', text: '이후 응답은 제외해야 함', meta: '' },
    ];

    expect(messagesBeforeEditedRequest(messages, 'u2')?.map((message) => message.id)).toEqual(['u1']);
    expect(messagesBeforeEditedRequest(messages, 'missing')).toBeNull();
  });

  test('lists active rules without treating a question as a change request', () => {
    const action = resolveLocalChatAction('현재 작성 규칙이 뭐야?', rules, SAMPLE_CASES[0]);
    expect(action?.meta).toBe('작성 규칙');
    expect(action?.reply).toContain('현재 활성 작성 규칙은 2건이에요.');
    expect(action?.reply).toContain('검토의견은 존댓말로 쓴다.');
    expect(action?.reply).toContain('비활성 규칙 1건은 제외했어요.');
    expect(action?.reply).not.toContain('영문 약어를 먼저 쓴다.');
  });

  test('lists blanks from the current tables, including placeholder dates', () => {
    const sample = SAMPLE_CASES[2];
    const current = {
      ...sample,
      adrRows: [{ ...sample.adrRows[0], startDate: 'YYYY-MM-DD' }],
      suspectRows: [{ ...sample.suspectRows[0], endDate: '' }],
      concomRows: [],
    };
    const action = resolveLocalChatAction('이 보고서에서 빈칸만 알려줘.', [], current);
    expect(action?.meta).toBe('빈칸 확인');
    expect(action?.reply).toContain('이상반응 1 (어지럼): 발현일');
    expect(action?.reply).toContain('의심약 1 (명문염산페치딘주사 25mg (Pethidine · IV)): 투여 종료일');
    expect(action?.reply).toContain('종료일은 치료 중이라 비어 있을 수 있어요.');
    expect(action?.fieldJumps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetAriaLabel: '이상반응 발현일 1' }),
        expect.objectContaining({ targetAriaLabel: '의심약 종료일 1' }),
      ])
    );
  });

  test('checks narrative and table date mismatches without modifying the report', () => {
    const sample = SAMPLE_CASES[2];
    const mismatched = {
      ...sample,
      dateSort: '2026-11-10',
      detail: '11월 3일 오전 투약 후 발진이 발생하여 중단하였다.',
      adrRows: [{ ...sample.adrRows[0], term: '발진', startDate: '2026-11-04', endDate: '' }],
      suspectRows: [{ ...sample.suspectRows[0], startDate: '2026-11-03', endDate: '2026-11-03' }],
      concomRows: [],
    };
    const action = resolveLocalChatAction('날짜가 맞는지도 봐줘.', [], mismatched);
    expect(action?.meta).toBe('날짜 확인');
    expect(action?.reply).toContain('2026-11-04');
    expect(action?.reply).toContain('11월 3일');
    expect(action?.reply).toContain('원기록으로 확인');
    expect(action?.fieldJumps).toEqual(
      expect.arrayContaining([expect.objectContaining({ targetAriaLabel: '이상반응 발현일 1' })])
    );

    const aligned = {
      ...mismatched,
      adrRows: [{ ...mismatched.adrRows[0], startDate: '2026-11-03' }],
    };
    const alignedAction = resolveLocalChatAction('본문과 표 날짜가 맞는지 확인해줘.', [], aligned);
    expect(alignedAction?.meta).toBe('날짜 확인');
    expect(alignedAction?.reply).toContain('불일치가 없어요');
    expect(alignedAction?.fieldJumps ?? []).toHaveLength(0);

    expect(resolveLocalChatAction('발현일을 11월 3일로 수정해줘.', [], mismatched)).toBeNull();
  });

  test('does not intercept requests that ask the app to fill or change something', () => {
    expect(resolveLocalChatAction('빈칸을 채워줘.', [], SAMPLE_CASES[2])).toBeNull();
    expect(resolveLocalChatAction('현재 작성 규칙 확인해줘.', rules, SAMPLE_CASES[0])?.meta).toBe('작성 규칙');
    expect(resolveLocalChatAction('이번 문서만 존댓말로 써줘.', rules, SAMPLE_CASES[0])).toBeNull();
    expect(resolveLocalChatAction('WHO-UMC 규칙이 뭐야?', rules, SAMPLE_CASES[0])).toBeNull();
  });

  test('recognizes ordinal apply and last-action undo without intercepting rewrites', () => {
    expect(parseProposalFollowup('두 번째 것만 적용해줘.')).toEqual({ kind: 'apply', index: 1 });
    expect(parseProposalFollowup('2번째 제안 적용')).toEqual({ kind: 'apply', index: 1 });
    expect(parseProposalFollowup('아까 건 다시 되돌려.')).toEqual({ kind: 'undo' });
    expect(parseProposalFollowup('두 번째 문장을 고쳐줘.')).toBeNull();
    expect(parseProposalFollowup('모두 적용해줘.')).toBeNull();
  });

  test('distinguishes report-only rules, global promotions, and non-rule requests', () => {
    expect(parseChatRuleCommand('이번 문서만 존댓말로 써줘.')).toEqual({
      scope: 'report',
      text: '존댓말로 써줘.',
    });
    expect(parseChatRuleCommand('이번 보고서만 짧게 써줘.')).toEqual({
      scope: 'report',
      text: '짧게 써줘.',
    });
    expect(parseChatRuleCommand('이 보고서에서만 WHO-UMC 단어는 언급하지 마.')).toEqual({
      scope: 'report',
      text: 'WHO-UMC 단어는 언급하지 마.',
    });
    expect(parseChatRuleCommand('앞으로 모든 보고서에도 그렇게 해줘.', '짧게 써줘.')).toEqual({
      scope: 'global',
      text: '짧게 써줘.',
      promotedFromReport: true,
    });
    // 승격도 공통 적용 범위가 있어야 한다. 현재 환자 범위는 전역으로 올리지 않는다.
    expect(parseChatRuleCommand('이 환자에게는 앞으로도 그렇게 해줘.', '짧게 써줘.')).toBeNull();
    // 전역 범위 표현이 부정문 안에 있으면 적용 범위가 아니다.
    expect(
      parseChatRuleCommand('모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘.', '짧게 써줘.'),
    ).toBeNull();
    expect(
      parseChatRuleCommand(
        '모든 보고서에는 적용하지는 말고 이 환자에게만 그렇게 해줘.',
        '짧게 써줘.',
      ),
    ).toBeNull();
    expect(
      parseChatRuleCommand(
        '모든 보고서에는 이 규칙을 적용하지 말고 이 환자에게만 그렇게 해줘.',
        '짧게 써줘.',
      ),
    ).toBeNull();
    expect(
      parseChatRuleCommand(
        '모든 보고서에는 똑같이 적용하지 말고 이 환자에게만 그렇게 해줘.',
        '짧게 써줘.',
      ),
    ).toBeNull();
    // 범위·참조·동사가 서로 다른 절에 있어도 합쳐서 승격하지 않는다.
    expect(
      parseChatRuleCommand(
        '이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야.',
        '짧게 써줘.',
      ),
    ).toBeNull();
    // 별도 절에서 모든 보고서 적용을 명시하면 현재 환자 지시와 함께 있어도 승격한다.
    expect(
      parseChatRuleCommand(
        '이 환자에게만 그렇게 해줘. 앞으로 모든 보고서에도 그렇게 해줘.',
        '짧게 써줘.',
      ),
    ).toEqual({
      scope: 'global',
      text: '짧게 써줘.',
      promotedFromReport: true,
    });
    // 현재 환자 지시와 새 전역 규칙이 한 입력에 있어도 전역 규칙 절만 저장한다.
    expect(
      parseChatRuleCommand(
        '이 환자에게만 합성약 B 복용 여부를 기록해줘. 앞으로 모든 보고서는 존댓말로 작성해줘.',
        '짧게 써줘.',
      ),
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 작성해줘.',
    });
    expect(
      parseChatRuleCommand(
        '앞으로 모든 보고서는 존댓말로 작성해줘. 이 환자에게만 합성약 B 복용 여부를 기록해줘.',
        '짧게 써줘.',
      ),
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 작성해줘.',
    });
    // 적용 범위가 같은 두 문장은 함께 보존한다.
    expect(
      parseChatRuleCommand(
        '앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.',
        '짧게 써줘.',
      ),
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.',
    });
    // '말고' 뒤의 같은 전역 지시도 끝까지 보존한다.
    expect(
      parseChatRuleCommand(
        '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.',
        '짧게 써줘.',
      ),
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.',
    });
    // '말고' 뒤 지시가 현재 환자·이번 요청에 한정되면 연결어 앞까지만 저장한다.
    expect(
      parseChatRuleCommand(
        '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 이 환자의 발진 사진은 이번에만 첨부해줘.',
        '짧게 써줘.',
      ),
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고',
    });
    // '이번에만'·'이번 요청에만' 일회성 문체 지시는 공통 규칙이 아니다.
    expect(parseChatRuleCommand('이번에만 존댓말로 써줘.')).toBeNull();
    expect(parseChatRuleCommand('이번 요청에만 존댓말로 써줘.')).toBeNull();
    // 별도의 명시적 전역 지시가 있으면 그 절만 저장한다.
    expect(
      parseChatRuleCommand('이번에만 존댓말로 써줘. 앞으로 모든 보고서는 존댓말로 작성해줘.'),
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 작성해줘.',
    });
    expect(parseChatRuleCommand('앞으로 모든 보고서는 존댓말로 작성해줘.')).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 작성해줘.',
    });
    // 반대로 모든 보고서에 적용할 제외 규칙은 범위 부정이 아니라 새 전역 규칙이다.
    expect(
      parseChatRuleCommand('앞으로 모든 보고서에서 환자 이름은 제외해줘', '짧게 써줘.'),
    ).toEqual({ scope: 'global', text: '앞으로 모든 보고서에서 환자 이름은 제외해줘' });
    expect(
      parseChatRuleCommand('앞으로 모든 보고서에서 중복 문장은 제외해줘', '짧게 써줘.'),
    ).toEqual({ scope: 'global', text: '앞으로 모든 보고서에서 중복 문장은 제외해줘' });
    expect(parseChatRuleCommand('앞으로 모든 보고서에 이 규칙을 추가해.', '존댓말로 써줘.')).toEqual({
      scope: 'global',
      text: '존댓말로 써줘.',
      promotedFromReport: true,
    });
    expect(
      parseChatRuleCommand('앞으로 모든 보고서에서 검토의견은 존댓말로 작성해줘.', '짧게 써줘.')
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서에서 검토의견은 존댓말로 작성해줘.',
    });
    expect(parseChatRuleCommand('규칙은 그대로 두고 요약해줘.')).toBeNull();
    expect(parseChatRuleCommand('이번 보고서만 상세내용 작성해줘.')).toBeNull();
    expect(parseChatRuleCommand('가'.repeat(605) + ' 존댓말로 써줘.')).toBeNull();
    // '앞으로'가 붙어도 임상 지시는 공통 작성 규칙이 아니다.
    expect(parseChatRuleCommand('앞으로 합성약 A는 복용하지 말라고 교육해줘.')).toBeNull();
    expect(parseChatRuleCommand('앞으로 합성약 A는 계속 복용하라고 안내해줘.')).toBeNull();
    expect(parseChatRuleCommand('앞으로 합성약 A 복용 시간을 기록해줘.')).toBeNull();
    // '앞으로'는 시간 범위이고, '이 환자'는 적용 범위가 아니다.
    expect(parseChatRuleCommand('이 환자의 발진 사진도 앞으로 기록해줘')).toBeNull();
    // 반대로 명시적인 모든 보고서 범위의 문체 변경은 공통 규칙이다.
    expect(parseChatRuleCommand('앞으로 모든 보고서는 존댓말로 해줘')).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 해줘',
    });
  });

  test('질문·상담·부정·인용된 규칙 명령은 저장 명령으로 판정하지 않는다', () => {
    for (const question of [
      '앞으로 모든 보고서에 존댓말을 적용하면 어떤 장단점이 있어?',
      '앞으로 모든 보고서에 존댓말을 적용하면 어떤 장단점이 있어',
      '모든 보고서에 간결체를 적용하면 어떤 문제가 있어?',
      '앞으로 모든 보고서는 존댓말로 쓰는 게 좋을까?',
      '앞으로 모든 보고서에 존댓말을 적용해도 될까',
      '모든 보고서에 존댓말을 적용하면 좋을 것 같아?',
      '모든 보고서에서 존댓말을 쓸지 고민이야',
      '모든 보고서에 존댓말 규칙을 추가하면 어떻게 돼?',
    ]) {
      expect(parseChatRuleCommand(question), question).toBeNull();
    }
    for (const negative of [
      '아직 저장하지 마',
      '지금은 저장하지 말고',
      '앞으로 모든 보고서에 존댓말을 저장하지 마',
      '공통 규칙에 추가하지 마',
      '모든 보고서에 존댓말을 적용하지 마',
      '그만',
      '취소',
    ]) {
      expect(parseChatRuleCommand(negative), negative).toBeNull();
    }
    for (const quoted of [
      '"앞으로 모든 보고서는 존댓말로 작성해줘"',
      '"앞으로 모든 보고서는 존댓말로 작성해줘"라고 저장해줘',
      '사용자가 "앞으로 모든 보고서는 존댓말로 작성해줘"라고 물었어',
      '“앞으로 모든 보고서에 존댓말을 적용해줘” 같은 명령은 저장하지 마',
      "'모든 보고서는 간결체로 작성해줘'라는 예시",
    ]) {
      expect(parseChatRuleCommand(quoted), quoted).toBeNull();
    }
    // 명시적 전역 요청과 이번 문서 한정 요청은 그대로 규칙 명령으로 남는다.
    expect(parseChatRuleCommand('앞으로 모든 보고서에 존댓말을 적용해줘.')).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서에 존댓말을 적용해줘.',
    });
    expect(parseChatRuleCommand('앞으로 모든 보고서는 존댓말로 써줄래?')).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 써줄래?',
    });
    expect(parseChatRuleCommand('이번 문서만 존댓말로 써줘.')).toEqual({
      scope: 'report',
      text: '존댓말로 써줘.',
    });
  });

  test('lists report-scoped temporary rules separately in active rule queries', () => {
    const action = resolveLocalChatAction(
      '현재 작성 규칙이 뭐야?',
      rules,
      SAMPLE_CASES[0],
      ['존댓말로 써줘.']
    );
    expect(action?.meta).toBe('작성 규칙');
    expect(action?.reply).toContain('현재 활성 작성 규칙은 2건이에요.');
    expect(action?.reply).toContain('이 보고서에만 적용 중인 임시 규칙 (1건)');
    expect(action?.reply).toContain('존댓말로 써줘.');

    const tempOnly = resolveLocalChatAction(
      '현재 작성 규칙이 뭐야?',
      [],
      SAMPLE_CASES[0],
      ['짧게 써줘.']
    );
    expect(tempOnly?.reply).toContain('공통 활성 작성 규칙은 없고');
    expect(tempOnly?.reply).toContain('짧게 써줘.');
  });

  test('recognizes mid-flight literature scope narrowing without saving as a rule', () => {
    expect(parseInProgressScopeNarrow('잠깐, 문헌은 빼줘')).toEqual({
      action: 'skip_literature',
      label: '문헌 조회 제외',
    });
    expect(parseInProgressScopeNarrow('논문 검색은 건너뛰고 평가해줘.')).toEqual({
      action: 'skip_literature',
      label: '문헌 조회 제외',
    });
    expect(parseInProgressScopeNarrow('문헌 조회해줘.')).toBeNull();
    expect(parseChatRuleCommand('잠깐, 문헌은 빼줘')).toBeNull();
    expect(
      parseChatRuleCommand('HD #3 BP 85/50 측정되어 해당 약물은 다시 복용하지 마라고 교육함.')
    ).toBeNull();
  });

  test('does not hijack long EMR paste with 시점·확인·빈칸 words into local lookups', () => {
    const longEmr = [
      '2026-09-11 S상결장 게실염으로 복강경 전방절제술 시행. 수술 후 PCA-FENTANYL 투여 중 09:50경 식은땀 발생하여 주입 중단.',
      '10:02 FNT line clamping, 10:30 subsided, 11:20 재발, 15:07 소실. 9/13 BT 38.2, PR 140, sinus tachycardia 확인.',
      '확인 결과 발현 시점은 수술 후 2일째이며 빈칸 항목이 일부 남아 있음. 날짜가 맞는지 확인 필요.',
      '경과기록: 09:50 발한, 10:30 호전, 11:20 재발, 15:07 소실. 병용약 tramadol, propacetamol, acetaminophen.',
    ].join('\n');
    expect(resolveLocalChatAction(longEmr, rules, SAMPLE_CASES[0])).toBeNull();
    expect(resolveLocalChatAction(longEmr, rules, SAMPLE_CASES[0], ['존댓말로 써줘.'])).toBeNull();

    // 같은 단어가 들어 있어도 짧은 읽기 전용 조회는 계속 동작한다.
    expect(resolveLocalChatAction('날짜가 맞는지도 봐줘.', [], SAMPLE_CASES[0])?.meta).toBe('날짜 확인');
    expect(resolveLocalChatAction('현재 작성 규칙이 뭐야?', rules, SAMPLE_CASES[0])?.meta).toBe('작성 규칙');
  });

  test('handles messy EMR dates, excludes clinical ratios, and answers combined blank+date checks', () => {
    const messyCase = {
      ...SAMPLE_CASES[0],
      detail: '26.11.03 내원 당시 BP 85/50, VAS 4/10, 아세트아미노펜 1/2정 투여 후 11/4 발진이 지속됨.',
      adrRows: [
        { ...SAMPLE_CASES[0].adrRows[0], term: '발진', startDate: '2026-11-05', endDate: '' },
      ],
      suspectRows: [
        { ...SAMPLE_CASES[0].suspectRows[0], drug: '가상약 A', dose: '100mg', startDate: '2026-11-03', endDate: '2026-11-04' },
      ],
    };

    const dateOnly = resolveLocalChatAction('본문과 표 날짜가 맞는지 확인해줘.', [], messyCase);
    expect(dateOnly?.meta).toBe('날짜 확인');
    expect(dateOnly?.reply).toContain('2026-11-03');
    expect(dateOnly?.reply).toContain('11월 4일');
    expect(dateOnly?.reply).not.toContain('4월 10일');
    expect(dateOnly?.reply).not.toContain('1월 2일');

    const combined = resolveLocalChatAction('빈칸이랑 날짜 불일치 둘 다 확인해줘.', [], messyCase);
    expect(combined?.meta).toBe('빈칸 · 날짜 확인');
    expect(combined?.reply).toContain('종료일');
    expect(combined?.reply).toContain('2026-11-05');
    expect(combined?.fieldJumps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetAriaLabel: '이상반응 종료일 1' }),
        expect.objectContaining({ targetAriaLabel: '이상반응 발현일 1' }),
      ])
    );
  });

  test('detects trailing explanation-only questions while ignoring past-tense EMR notes', () => {
    const pastedEmrWithExplainOnly = [
      '# IBS',
      '2024 IGRA (-)',
      '2026-02-10 Calprotectin 20.0',
      '2026.11 MAYO 3, MES 1, Bleeding 1 -> AZA 복용시 고열',
      '이거 설명만해줘',
    ].join('\n');
    expect(hasExplicitEdgeQuestion(pastedEmrWithExplainOnly)).toBe(true);
    expect(hasExplicitEdgeQuestion('2026-11-01 복용 기록\n이거 해석해줘')).toBe(true);
    expect(hasExplicitEdgeQuestion('2026-11-01 복용 기록\n요약만해줘')).toBe(true);

    const clinicalNoteOnly = [
      '2026-11-01 09:00 내원. 환자에게 설명함: 합성약 A 복용 후 두드러기 발생 가능.',
      '2026-11-04 09:00 발진 소실. 환자에게 재노출 주의를 설명함.',
    ].join('\n');
    expect(hasExplicitEdgeQuestion(clinicalNoteOnly)).toBe(false);
  });
});

test('recognizes a request to delegate judgment without treating factual answers as instructions', async () => {
  const { isClarificationJudgmentRequest } = await import('../domain/chatActions');
  expect(isClarificationJudgmentRequest('너가 알아서 판단해봐')).toBe(true);
  expect(isClarificationJudgmentRequest('기록 보고 평가해줘')).toBe(true);
  expect(isClarificationJudgmentRequest('판단 좀 해줘')).toBe(true);
  expect(isClarificationJudgmentRequest('이 질문은 네가 판단해줘')).toBe(true);
  expect(isClarificationJudgmentRequest('이 질문 어떻게 답해야 해?')).toBe(true);
  expect(isClarificationJudgmentRequest('지침을 보고 판단해줘')).toBe(true);
  expect(isClarificationJudgmentRequest('판단해줄래?')).toBe(true);
  expect(isClarificationJudgmentRequest('이거 네가 평가해줘')).toBe(true);
  expect(isClarificationJudgmentRequest('검토 좀 부탁해')).toBe(true);
  expect(isClarificationJudgmentRequest('판단 어려움. 입원 이력 있음')).toBe(false);
  expect(isClarificationJudgmentRequest('담당의가 평가함')).toBe(false);
  expect(isClarificationJudgmentRequest('평가 보류')).toBe(false);
  expect(isClarificationJudgmentRequest('평가 기준은 존댓말로 해줘')).toBe(false);
});

describe('MedDRA follow-up routing', () => {
  const lookupMessage = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
    id: 'a1',
    sender: 'ai',
    text: '로컬 MedDRA DB 조회 결과 (한국어 100건 · 영문 100건)\n\n1. **구역** → 구역 / Nausea (`LLT 10028813`)',
    meta: '로컬 MedDRA 조회',
    meddraLookup: { outcome: 'matched', terms: ['구역'] },
    ...overrides,
  });

  test('extracts only the new term from a short follow-up question', () => {
    expect(extractMeddraFollowupTerms('오심은?')).toEqual(['오심']);
    expect(extractMeddraFollowupTerms('구역 찾아봐')).toEqual(['구역']);
    expect(extractMeddraFollowupTerms('오심, 구역 찾아봐')).toEqual(['오심', '구역']);
    expect(extractMeddraFollowupTerms('오심 메드라 코드 알려줘')).toEqual(['오심']);
    expect(isMeddraFollowupRequest('오심은?')).toBe(true);
    expect(isMeddraFollowupRequest('구역 찾아봐')).toBe(true);
    expect(isMeddraFollowupRequest('발진 원인은?')).toBe(false);
    expect(isMeddraFollowupRequest('이거 뭐야?')).toBe(false);
  });

  test('keeps every term in single-line code requests and numbered comma lists', () => {
    const cur = SAMPLE_CASES[0];
    expect(extractMeddraLookupTerms('구역 메드라 코드, 오심 메드라 코드 알려줘', cur).terms).toEqual(['구역', '오심']);
    expect(extractMeddraLookupTerms('1. 구역, 오심\n2. 두통', cur).terms).toEqual(['구역', '오심', '두통']);
  });

  test('keeps more than thirty MedDRA terms and finds a lookup older than the last six messages', () => {
    const cur = SAMPLE_CASES[0];
    const numbered = Array.from({ length: 35 }, (_, index) => `${index + 1}. 합성증상${index + 1}`).join('\n');
    expect(extractMeddraLookupTerms(numbered, cur).terms).toHaveLength(35);

    const messages = [
      lookupMessage(),
      ...Array.from({ length: 8 }, (_, index) => ({
        id: `a_${index}`,
        sender: 'ai' as const,
        text: `합성 후속 답변 ${index}`,
        meta: '합성 응답',
      })),
    ];
    expect(resolveMeddraFollowUp('왜 이전 조회가 실패한 것처럼 보여?', messages, { sameCase: true }))
      .toMatchObject({ kind: 'explain', record: { outcome: 'matched' } });
  });

  test('inherits a prior lookup only in the same report and conversation', () => {
    const messages = [lookupMessage()];
    expect(resolveMeddraFollowUp('오심은?', messages, { sameCase: true })).toEqual({ kind: 'lookup', terms: ['오심'] });
    expect(resolveMeddraFollowUp('구역 찾아봐', messages, { sameCase: true })).toEqual({ kind: 'lookup', terms: ['구역'] });
    expect(resolveMeddraFollowUp('발진 원인은?', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('오심은?', [], { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('오심은?', messages, { sameCase: false })).toBeNull();
    expect(resolveMeddraFollowUp('오심은?', messages, { sameCase: true, edited: true })).toBeNull();
  });

  test('does not treat thanks or document requests as MedDRA follow-up lookups', () => {
    const messages = [lookupMessage()];
    expect(resolveMeddraFollowUp('고마워', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('본문 요약해줘', messages, { sameCase: true })).toBeNull();
  });

  test('does not decide a lookup from shortness alone for rules or replay requests', () => {
    const messages = [lookupMessage()];
    expect(isMeddraFollowupRequest('앞으로 모든 보고서는 존댓말로 해줘')).toBe(false);
    expect(isMeddraFollowupRequest('이전 답변 다시 보여줘')).toBe(false);
    expect(resolveMeddraFollowUp('앞으로 모든 보고서는 존댓말로 해줘', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('이전 답변 다시 보여줘', messages, { sameCase: true })).toBeNull();
    // 같은 자리에서 실제 용어 질문은 계속 새 용어 조회로 이어진다.
    expect(resolveMeddraFollowUp('오심은?', messages, { sameCase: true })).toEqual({ kind: 'lookup', terms: ['오심'] });
    expect(resolveMeddraFollowUp('구역 찾아봐', messages, { sameCase: true })).toEqual({ kind: 'lookup', terms: ['구역'] });
  });

  test('lets an explicit multi-term lookup bypass the prior-context term extractor', () => {
    const messages = [lookupMessage()];
    // 명시적 조회 요청은 일반 MedDRA 경로가 두 검색어를 모두 추출하도록 후속 상속을 끊는다.
    expect(resolveMeddraFollowUp('구역 메드라 코드, 오심 메드라 코드 알려줘', messages, { sameCase: true })).toBeNull();
  });

  test('explains lookup failure from the recorded execution outcome', () => {
    const explain = (outcome: 'no-index' | 'no-terms' | 'no-match' | 'matched' | 'unavailable', text = '왜 조회가 안 되지?') =>
      resolveMeddraFollowUp(text, [lookupMessage({ meddraLookup: { outcome, terms: outcome === 'no-terms' ? [] : ['오심'] } })], { sameCase: true });
    expect(explain('no-index')).toMatchObject({ kind: 'explain' });
    expect((explain('no-index') as { reply: string }).reply).toContain('등록되어 있지 않아');
    expect((explain('no-terms') as { reply: string }).reply).toContain('검색어가 없어');
    expect((explain('no-match') as { reply: string }).reply).toContain('일치 항목을 찾지 못했습니다');
    expect((explain('no-match') as { reply: string }).reply).toContain('검색어: 오심');
    expect((explain('matched') as { reply: string }).reply).toContain('결과가 있었습니다');
    expect((explain('unavailable') as { reply: string }).reply).toContain('웹 미리보기');
    // 사용자는 조회를 요청했지만 AI 답변에 실행 기록이 없으면 미실행으로 안내한다.
    const noRecord = resolveMeddraFollowUp('왜 조회가 안 되지?', [
      { id: 'u1', sender: 'user', text: '오심 메드라 코드 알려줘', meta: '나 · 방금' },
      { id: 'a1', sender: 'ai', text: '조회 기능이 연결되어 있지 않습니다.', meta: '' },
    ], { sameCase: true });
    expect(noRecord).toMatchObject({ kind: 'explain' });
    expect((noRecord as { reply: string }).reply).toContain('실행된 기록을 찾지 못했습니다');
  });

  test('keeps explaining the same no-match record after its own explanation message', () => {
    const messages = [lookupMessage({ meddraLookup: { outcome: 'no-match', terms: ['오심'] } })];
    const first = resolveMeddraFollowUp('왜 조회가 안 되지?', messages, { sameCase: true });
    expect(first).toMatchObject({ kind: 'explain' });
    const firstReply = (first as { reply: string }).reply;
    expect(firstReply).toContain('일치 항목을 찾지 못했습니다');
    // 실행 안내 메시지는 조회 성공 기록이 아니다. 두 번째 질문도 같은 실행 결과를 설명해야 한다.
    const afterExplanation: ChatMessage[] = [
      ...messages,
      { id: 'a2', sender: 'ai', text: firstReply, meta: '로컬 MedDRA 실행 안내' },
    ];
    const second = resolveMeddraFollowUp('왜 조회가 안 되지?', afterExplanation, { sameCase: true });
    expect(second).toMatchObject({ kind: 'explain' });
    expect((second as { reply: string }).reply).toContain('일치 항목을 찾지 못했습니다');
    expect((second as { reply: string }).reply).not.toContain('결과가 있었습니다');
  });

  test('filters EMR section headers and leading labels from MedDRA term extraction', () => {
    const cur = SAMPLE_CASES[0];
    const prompt = ['Past History', '당뇨', '기타  BPH, EGC', '메드라 코드 알려줘'].join('\n');
    expect(extractMeddraLookupTerms(prompt, cur).terms).toEqual(['당뇨', 'BPH', 'EGC']);
    const qualified = ['Past History', '당뇨', '기타  BPH, EGC IIc WD, s/p ESD(2026.06.17)', '메드라 코드 알려줘'].join('\n');
    expect(extractMeddraLookupTerms(qualified, cur).terms).toEqual([
      '당뇨',
      'BPH, EGC IIc WD, s/p ESD(2026.06.17)',
    ]);
    expect(extractMeddraLookupTerms('과거력: 고혈압\n메드라 코드 알려줘', cur).terms).toEqual(['고혈압']);
  });

  test('recognizes 8-digit MedDRA codes, DB existence checks, bare terms, and recheck follow-ups', () => {
    const formattedLookup = lookupMessage({
      text: '로컬 MedDRA DB 조회 결과 (한국어 100건 · 영문 100건)\n\n1. **구역** → 구역 (10028813) | Nausea',
    });
    const messages = [formattedLookup];

    expect(isMeddraTopic('가려움 (10023084) 이거는?')).toBe(true);
    expect(isMeddraLookupRequest('가려움 (10023084) 이거는?')).toBe(true);
    expect(isMeddraLookupRequest('근데 우리 자료에 가려움 (10023084) 있지 않아?')).toBe(true);
    expect(isMeddraLookupRequest('10023084')).toBe(true);
    // 비교 질문은 로컬 단순 조회 대신 DB 컨텍스트가 주입되는 LLM 경로로 보낸다.
    expect(isMeddraTopic('10023084랑 10037087 차이 알려줘')).toBe(true);
    expect(isMeddraLookupRequest('10023084랑 10037087 차이 알려줘')).toBe(false);

    expect(extractMeddraFollowupTerms('가려움 (10023084) 이거는?')).toEqual(['가려움 (10023084)']);
    expect(extractMeddraFollowupTerms('근데 우리 자료에 가려움 (10023084) 있지 않아?')).toEqual(['가려움 (10023084)']);
    expect(resolveMeddraFollowUp('가려움증', messages, { sameCase: true })).toEqual({ kind: 'lookup', terms: ['가려움증'] });
    expect(resolveMeddraFollowUp('가려움증 이거는?', messages, { sameCase: true })).toEqual({ kind: 'lookup', terms: ['가려움증'] });

    const afterCodeQuestion: ChatMessage[] = [
      formattedLookup,
      { id: 'u2', sender: 'user', text: '근데 우리 자료에 가려움 (10023084) 있지 않아?', meta: '나 · 방금' },
      { id: 'a2', sender: 'ai', text: '이전 LLM 답변', meta: 'stub · 질문' },
    ];
    expect(resolveMeddraFollowUp('확인해보라고', afterCodeQuestion, { sameCase: true })).toEqual({
      kind: 'lookup',
      terms: ['가려움 (10023084)'],
    });

    // 단독 감탄·응답·메타 질문은 MedDRA 용어 조회로 오인하지 않는다.
    expect(resolveMeddraFollowUp('뭐래??', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('네', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('알겠어', messages, { sameCase: true })).toBeNull();
    // 유사 용어 추천·대화형 후속 질문은 로컬 DB 리터럴 검색어로 흡수하지 않고 LLM 맥락으로 넘긴다.
    expect(isMeddraFollowupRequest('비슷한거는 없어?')).toBe(false);
    expect(resolveMeddraFollowUp('비슷한거는 없어?', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('유사한 표현 추천해줘', messages, { sameCase: true })).toBeNull();
    expect(meddraTopicForRequest('비슷한거는 없어?', { directTopic: false, recentMeddra: true })).toBe(true);
    // 새 형식(한글 (코드) | 영문)도 matched 기록으로 복원된다.
    expect(
      resolveMeddraFollowUp(
        '왜 조회가 안 되지?',
        [
          lookupMessage({
            meddraLookup: undefined,
            text: '로컬 MedDRA DB 조회 결과\n\n1. **없는용어** → 로컬 DB 일치 항목 없음\n2. **구역** → 구역 (10028813) | Nausea',
          }),
        ],
        { sameCase: true },
      ),
    ).toMatchObject({ kind: 'explain', record: { outcome: 'matched' } });
  });

  test('offers explicit A4 adoption choice when proofreading is requested on an empty A4 with chat EMR text', async () => {
    const mod = await import('../domain/chatActions');
    const fn = (mod as Record<string, unknown>).buildEmptyA4ProofreadChoice as
      | ((text: string, attachedTexts?: string[], attachmentLabels?: string[]) => {
          question: string;
          options: Array<{ id: string; label: string; request?: string }>;
        } | null)
      | undefined;
    expect(typeof fn).toBe('function');
    expect(fn!('첨삭해줘')).toBeNull();
    expect(fn!('본문 첨삭해줘.')).toBeNull();

    const emrPaste = [
      '2026-11-01 합성약 A 100mg 투여 시작',
      '2026-11-03 전신 발진 및 가려움 발생, BP 110/70, HR 82',
      '투약 중단 후 증상 호전됨',
      '위 EMR 내용 첨삭해줘.',
    ].join('\n');
    const prompt = fn!(emrPaste, [], []);
    expect(prompt).not.toBeNull();
    expect(prompt?.options.map((option) => option.id)).toEqual([
      'adopt_emr_edit',
      'adopt_emr_write',
      'custom',
    ]);
    expect(prompt?.options[0].label).toContain('채팅 내용을 A4 초안으로 반영');
  });
});

describe('채팅 로컬 조회·규칙 회귀', () => {
  test('MedDRA와 문헌을 함께 묻는 질문은 로컬 조회로 끝내지 않는다', () => {
    expect(isMeddraLookupRequest('오심 메드라 코드랑 PubMed 문헌 근거도 알려줘')).toBe(false);
    expect(isMeddraLookupRequest('메드라 코드는 빼고 문헌만 알려줘')).toBe(false);
    expect(isMeddraLookupRequest('메드라 코드가 뭔지 설명해줘')).toBe(false);
    expect(isMeddraLookupRequest('오심 메드라 코드 알려줘')).toBe(true);
  });

  test('한 입력의 보고서 한정 규칙과 전역 규칙을 함께 보존한다', () => {
    expect(
      parseChatRuleCommand('이번 보고서만 짧게 써줘. 앞으로 모든 보고서는 존댓말로 작성해줘.'),
    ).toEqual({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로 작성해줘.',
      reportText: '짧게 써줘.',
    });
    expect(parseChatRuleCommand('이번 보고서만 짧게 써줘.')).toEqual({
      scope: 'report',
      text: '짧게 써줘.',
    });
  });

  test('임상 분석이 섞인 날짜·빈칸 요청은 로컬 정적 단답으로 가로채지 않는다', () => {
    const sample = SAMPLE_CASES[2];
    expect(resolveLocalChatAction('발현일이 투여 종료 후인데 인과성 확인해줘', [], sample)).toBeNull();
    expect(resolveLocalChatAction('빈칸이 많은데 원인 분석해줘', [], sample)).toBeNull();
    // 순수 단답 로컬 조회는 기존대로 즉시 응답한다.
    expect(resolveLocalChatAction('날짜가 맞는지도 봐줘.', [], sample)?.meta).toBe('날짜 확인');
    expect(resolveLocalChatAction('이 보고서에서 빈칸만 알려줘.', [], sample)?.meta).toBe('빈칸 확인');
    expect(isMeddraLookupRequest('오심 MedDRA 코드 확인하고 인과성이 어떤지 설명해줘')).toBe(false);
    expect(isMeddraLookupRequest('오심 메드라 코드 알려줘')).toBe(true);
  });

  test('규칙 저장과 본문 요청이 함께 들어온 복합 요청은 규칙과 남은 요청을 분리한다', () => {
    expect(parseChatRuleCommand('이번 보고서만 간결하게 쓰고 초안 만들어줘')).toEqual({
      scope: 'report',
      text: '간결하게',
      remainingRequest: '초안 만들어줘',
    });
    expect(parseChatRuleCommand('이번 보고서만 짧게 써줘.')).toEqual({
      scope: 'report',
      text: '짧게 써줘.',
    });
  });

  test('빈칸 이동 버튼은 1부터 시작하는 행 번호를 쓴다', () => {
    const sample = SAMPLE_CASES[2];
    const blanked = {
      ...sample,
      suspectRows: sample.suspectRows.map((row) => ({ ...row, action: '', rechallenge: '' })),
    };
    const action = resolveLocalChatAction('빈칸만 알려줘', [], blanked);
    expect(action?.fieldJumps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetAriaLabel: '의심약 투여 조치 1' }),
        expect.objectContaining({ targetAriaLabel: '의심약 재투여 여부 1' }),
      ]),
    );
  });

  test('빈 A4 EMR 첨삭 시 앞줄 명령어 문구를 제거하고, 3단계 복합 규칙의 초안 요청은 쓰기로 낮춘다', () => {
    expect(
      extractChatEmrCandidate('아래 EMR 내용으로 첨삭해줘.\n2026-08-10 가상항생제A정 500mg PO 복용 시작'),
    ).toBe('2026-08-10 가상항생제A정 500mg PO 복용 시작');
    expect(resolveRuleRemainingScope('초안 만들어줘', 'review')).toBe('write');
    expect(resolveRuleRemainingScope('초안 만들고 검토해줘', 'review')).toBe('review');
    expect(resolveRuleRemainingScope('리뷰해줘', 'review')).toBe('review');
  });
});
