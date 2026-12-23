# 변경이력

이 파일은 사람이 읽을 수 있게 정리한 버전별 변경 기록입니다. SemVer를 따릅니다.
이전 버전의 화면·환경별 확인 기록은 [이전 버전의 변경과 검증 기록](docs/development-wiki/verification-history.md)을 참고하세요.

## [Unreleased]

- 수정(표에서 사라지는 약과 이상반응): 긴 원문을 리뷰하면 AI가 찾은 의심약·병용약·이상반응을 앱이 단어만 보고 표에서 지우던 문제를 고쳤습니다. 같은 문단의 다른 약에 `hold`나 `거부`가 적혀 있거나, `전신 발진 발생함. 호흡곤란 없음.`처럼 다른 증상이 부정되어 있어도 지웠습니다. 이제 원문에 있는 근거가 하나도 없는 행만 빼고, 투약 여부·발생 여부·등급 근거가 불확실한 항목은 표에 남긴 채 `원문을 확인해 주세요` 안내 한 건으로 모아 보여 줍니다. 이 안내는 리뷰 대화에도 남아 앱을 다시 열어도 볼 수 있습니다. AI가 근거를 비워 보내면 앱이 엉뚱한 문단을 근거로 고른 뒤, 그 문단과 다르다며 의심약 이름과 용량을 비우거나 행을 지우던 문제도 고쳤습니다. 짧은 원문에서도 생기던 문제입니다. AI에게 보내는 원문에도 앱이 추측한 `부정`·`미투약` 표시를 붙이지 않습니다.
- 수정(중단 후 호전 점수): 약을 끊은 뒤 스테로이드 같은 다른 치료로 회복해 AI가 `중단 후 호전`을 0점으로 답해도, 앱이 표의 `투여중지`와 회복만 보고 한국형 3점·Naranjo 1점으로 바꾸던 문제를 고쳤습니다. 평가자가 확인 질문에 답한 값은 계속 AI보다 우선합니다.
- 수정(결과·조치·재투여·중대성 값 뒤바뀜): AI가 `재발 여부 불명`이나 `사망하지 않음`처럼 문장으로 답하면 앱이 단어만 보고 `이상사례 재발`·`치명적(사망)`으로 바꾸던 문제를 고쳤습니다. `비중대 아님`이 `비중대`로 바뀌던 문제도 함께 고쳤습니다. 이제 선택지와 같은 값만 받고, 그 밖의 문장은 추측하지 않은 채 원래 문구를 리뷰 안내에 보여 줍니다. 8,000자가 넘는 원문에서도 AI에게 표의 선택지와 ICH E2A 중대성 기준을 알려 줍니다.
- 수정(Naranjo 10번 객관적 증거): 본문에 이상반응과 무관한 심전도·혈압·영상 기록만 있어도 1점을 주고 AI의 0점까지 덮어쓰던 문제를 고쳤습니다.
- 수정(약물 조치의 부정·계획 구분): 리뷰·첨삭이 제안한 `투여중지`·`용량감소`·`용량증가`는 원문에서 그 조치에 직접 붙은 부정(`중단하지 않고 유지`)만 있으면 비웁니다. `중단 예정`·`중단을 권하였으나`처럼 실제 시행 여부가 애매하면 값을 지우지 않고 유지한 채 확인 안내를 표시합니다. 실제 시행 기록이 있으면 기존처럼 안내 없이 유지합니다.
- 수정(식약처 허가사항 이상반응 본문 누락): 허가사항 XML이 본문을 `<![CDATA[...]]>`로 감싸면 이상반응 내용이 통째로 사라져 링크만 남던 문제를 고쳤습니다. `<0.1%`·`ANC < 500` 같은 부등호 뒤의 글도 태그로 오인해 지우지 않습니다.
- 개선(사용자 규칙·설정 우선순위와 전달 정리):
  - 긴 평가 기준·공통 규칙·문서 규칙이 프롬프트의 적용 규칙 목록, 슬롯 값, 별도 규칙 블록에 반복 출력되던 경로를 `RuleCompiler`의 단일 출력으로 통합했습니다. 슬롯 값은 판정된 짧은 값만 담고, 활성 평가 방식 기준은 `[선택한 평가 방식]` 블록에 한 번만 표시합니다. 채팅 답변 문체 규칙은 보고서 본문·검토의견에 적용되지 않는다고 명시해 사용자 어미·분량·서식을 덮어쓰지 않게 했습니다.
  - 상세내용 서식과 검토의견 서식을 `detailStructure`·`opinionStructure` 슬롯으로 분리해 시간순 상세내용과 문단형 검토의견이 서로 충돌로 제외되지 않습니다. 안전 필터는 등급 고정 외에 점수·미상 상태·수치 강제 규칙도 Tier 1에서 차단하며, 문체만 다듬을 때 인용문·수치·단위·날짜·의약품명이 바뀌면 적용을 차단합니다. 로컬 대체 검토의견과 영문 제외 후처리도 쓰기 설정·평가 방식의 어미를 따르고 의약품명·단위·인용을 보존합니다.
  - 설정·리뷰 화면은 규칙을 `다음 요청에 전달할 규칙`과 `전달하지 않는 규칙과 사유`로 구분하고 비활성·범위 밖·안전 제한·같은 목록 충돌·상위 규칙 우선 등 구조화된 범주와 대상(서식·어미·분량 등)을 표시합니다. AI가 규칙을 지켰는지는 자동으로 판정하지 않고, 현재 검토의견의 문장 수와 글자 수를 보여 주어 평가자가 확인하게 합니다. 8,000/8,001자·12,000/12,001자·분해 실패 대체 경로가 같은 요청 시점 사용자 참고자료 사본을 검토의견 단계에 한 번만 전달하도록 통일했습니다.
  - 점수·등급·수치·용량·체중을 근거와 무관하게 고정하거나 빈칸을 채우도록 요구하는 규칙(표현·언어 변형 포함)을 Tier 1에서 차단하고 조건부 평가 기준·문체 요청과 영문 문체 지침은 보존합니다. 모델이 잘못된 규칙을 따르거나 문체 변환 중 없던 점수·검사 수치를 쓰더라도 원문·기존 표에 없는 환자 관측 수치·용량·체중은 표·상세내용·의견·환자 정보에 최종 적용되지 않으며, 관측값의 비교 방향(`미만`/`이상`/`초과`, 기호, 영문 비교어)·단위·값을 보존하고 CTCAE 기준치·참고 기준은 환자 관측값으로 승격하지 않습니다. 문항 근거 없는 점수 요약은 규칙 설정과 무관하게 자동 확정하지 않고, 금지·보존 지시와 일반 서식 문맥의 영문 points 규칙은 허용하며 단위 없는 체중·신장은 단위가 생략된 단일 관측값에만 기본 단위를 보완합니다. 선택한 평가 도구만 완료 메시지·쌍별 표·A4/KAERS 요약·로컬 대체 의견에 표시하고 내부 계산은 유지하며, CTCAE 해제 시 로컬 의견의 CTCAE 중증도 문장을 넣지 않습니다.
  - 약 이름 자리에 `의심약`·`초회 투여` 같은 말이 오거나 표의 약 이름에 제형·성분명이 붙어도 원문에 있는 용량이면 보류하지 않습니다. 이름이 확인된 다른 약의 용량은 계속 보류합니다. 원문에 단위가 없는 검사값에 단위가 붙으면 값을 유지하고 확인 안내를 남깁니다.
  - `Cr 1.8 mg/dL`·`ER 내원`을 약의 용량이나 제형으로 읽지 않습니다.
  - 문체 변환은 부정·부인·추정·가능성·권고·고려 표지를 확정으로 바꾸는 마지막 어미 치환을 거부하고 원문을 유지해 AI 확인으로 넘기며, 미리보기·적용 검증에서도 의미 표지 삭제를 차단합니다. 존댓말만 요청하면 기존 문단 구분·인용·단위·등급·약명을 유지합니다.
  - 채팅에서 `모든 보고서`를 가리킨 지시, 규칙 저장을 직접 요청한 말, `앞으로` 계속 쓸 문체를 정한 말만 공통 규칙으로 다룹니다. `식약처 가이드라인 기준으로 인과성 평가해줘`나 `존댓말로 고쳐줘`처럼 `가이드`·`지침`·`존댓말`이 들어간 평범한 요청을 규칙 저장으로 가로채지 않습니다. `모든 보고서에서 약물명은 성분명으로 표기해줘`처럼 이전에 저장되지 않던 지시는 저장 카드로 확인합니다.
  - 채팅으로 공통 규칙을 추가·승격하면 변경 대상·적용 범위·변경 내용을 보여 주는 확인 카드에서 승인한 경우에만 한 번 저장합니다. 질문이나 상담을 규칙으로 읽었을 때는 카드의 `저장하지 않고 답변받기`로 원래 물은 말의 답을 받습니다. `이번 보고서만 …` 규칙은 기존처럼 바로 적용하고, 답변에 `규칙 취소하고 답변받기` 단추를 붙여 되돌릴 수 있습니다. 물음표로 물은 말과 `저장하지 마`처럼 저장을 직접 거부한 말은 카드 없이 AI가 답합니다. 되돌리기는 그때 넣은 규칙만 빼고 문서를 바꾸지 않습니다. 설정 화면의 직접 저장 경로는 기존 동작을 유지합니다.
  - 긴 원문 리뷰의 외부 전송 확인 화면에 참고자료·상세내용·표·규칙까지 실제로 보내는 사용자 자료를 모두 표시합니다. 이전에는 EMR 원문과 요청만 표시했습니다. 도중에 다른 외부 AI로 바뀌어 다시 확인할 때도 전체 내용을 보여 줍니다.
  - AI가 검토의견을 주지 못해 앱이 만든 의견은 `짧게`·`2문장` 같은 규칙 문구로 줄이지 않고, 평가 방식에서 고른 문단을 모두 보여 줍니다. 문장 수는 마침표 없는 마지막 문장까지 셉니다.
  - 사용자 규칙의 부정된 문체 지시(예: 존댓말 쓰지 말고 간결체)를 반대로 해석하지 않고, 상세내용·검토의견 서식을 각각 나누어 전달합니다. `100자 이상`과 `5문장 이내`는 서로 다른 단위이므로 충돌로 보지 않습니다.
  - 리뷰 지적에 따라 보류된 검토의견·상세내용은 근거를 확인하기 전에는 적용할 수 없게 하고, 표 보류 카드에는 실제 값과 사유를 표시하며 처리할 건수에 포함합니다. 여러 단계를 함께 지정한 규칙은 각 단계에 전달합니다. `미확인`을 확정문으로 바꾸는 문체 변환을 막고, 공통 규칙을 승인한 뒤 남은 초안 요청은 승인한 규칙으로 이어서 작성합니다.
- 수정(근거와 임상 판단 보존):
  - AI 작성 문항이 모두 제외되면 규칙 계산 결과를 AI 출처로 표시하지 않습니다.
  - 쌍별 평가에서 WHO-UMC 상향이 차단되어도 AI가 제시한 유효한 한국형 v2.0·Naranjo 문항과 요약은 지우지 않습니다. 다만 사용자 확인 답변과 구조화된 원문 사실로 확정된 공통 사실과 배점이 모순되는 문항만 규칙 계산으로 되돌려 재계산하고, 독립적으로 유효한 AI 문항·요청 시점의 잠금 문항과 미상·미인식 문항은 보존합니다. 확인 질문의 유무나 상태 하나로 쌍을 버리지 않고, 미답변·미상·보류·재개방·모순 답변은 해당 사실을 미상으로 되돌려 이전 판정을 복원하지 않으며 잠금 문항과 유효한 답변은 보존합니다. 재계산 뒤에도 쌍 등급·문항·사례 요약·검토의견이 같은 판정을 가리키고 최초 차단 사유가 유지됩니다.
  - 상세내용 정리는 `(확인 필요)`·`추정`·`※` 뒤의 미복용 설명 같은 임상적 불확실성·부정 의미를 지우지 않고, `[negated]`·`[historical]`·`[uncertain]` 같은 내부 표식은 `(부정)`·`(과거력)`·`(불확실)`처럼 한국어 상태로 바꿉니다. 내부 스팬 ID·마크다운 제목·`H.1`·행정 자리표시만 제거하며 임상 괄호·가명 토큰·자동 정리 1회·`원문 복원` 원본 보존은 유지합니다. `오심 없음 [negated]`처럼 이미 부정으로 끝난 문장에는 이중 부정으로 읽히지 않게 표기를 겹치지 않습니다.
  - 비중대 행을 중대로 자동 변경하는 근거를 측정된 ANC(<500) 같은 숫자로 한정했습니다. `재입원`·`무과립구증`·`사망` 같은 서술은 누구의 일인지, 실제 있었던 일인지 코드가 추측하지 않고 AI가 정한 중대성을 그대로 둡니다. AI가 비중대로 둔 행에 관련 기록이 있으면 검증 요약에 원문 문장을 인용한 참고 안내를 남기며, 답변을 요구하지 않습니다. `특별한 이상 없었으나 발진 악화로 재입원함`처럼 같은 문장에 다른 부정이 있어도 기록을 놓치지 않습니다.
  - 검토의견의 등급·점수를 평가표에 맞춰 자동으로 바꾸지 않습니다. 평가표와 같은 값이 의견에 없으면 원문 문장과 기대값을 충돌 카드로 보여 주고, 평가자가 선택할 때만 그 값을 바꾸며 `Possible (재투여 기록 없음)` 같은 괄호 근거는 보존합니다. 같은 값과 다른 등급·점수가 함께 적혀 있으면 어느 쪽이 결론인지 추측하지 않고 참고 안내를 남깁니다. V4 패리티 검증도 같은 기준을 씁니다.
  - 약물 조치 가드레일은 `끊었다`·`멈췄다`·`종료했다` 같은 동의어를 실제 조치로 인정하고, `합성약 A`와 `합성약 AB`를 구분합니다. 원문에 조치 기록이 없거나 조치에 직접 부정이 붙었거나 다른 문장에 표의 다른 약 것으로 적힌 조치일 때만 비웁니다. 계획·조건이거나 약 이름이 멀리 떨어져 있거나 `합성약 A, 합성약 B 모두 중단`·`합성약 A를 합성약 B로 교체`처럼 한 문장에 표의 약이 둘 이상이면 AI가 정한 값을 남기고 확인 안내를 표시합니다.
- 수정(용량·횟수·간격의 예시 값): 리뷰 AI에게 보여 주는 표 예시의 용량·횟수·투여간격이 `1`이어서, 원문에 용법이 없는데도 AI가 `1`·`1`·`1`을 그대로 적는 일이 있었습니다. 예시에서 숫자를 뺐습니다. 횟수·투여간격과 단위 없는 용량은 앱이 원문과 자동으로 대조하지 않으므로 표에서 확인하세요.
- 개선(중대성 판단):
  - 리뷰 AI에게 중대성의 공식 기준(ICH E2A: 사망·생명 위협, 입원·연장, 장애, 선천적 기형, 의학적으로 중요한 상태)을 알려 줍니다. 지금까지는 기준 없이 "근거가 없으면 비워 두라"고만 해서, 입원이 아닌 중대 사건을 빈칸으로 두곤 했습니다.
  - 앱이 단어로 추측하던 규칙을 줄였습니다. `어머니가 재입원함`이나 `에피네프린 사용법 확인` 때문에 가벼운 발진이 CTCAE 3~4등급이 되거나, 다른 약의 ANC 수치 때문에 오심이 중대가 되지 않습니다. CTCAE 등급은 표의 사망 결과와 그 이상반응의 측정값으로만 계산합니다.
  - AI가 `중대하지 않음`·`입원하지 않음`처럼 적은 값을 중대로 바꾸지 않습니다. `중대 (입원 여부 확인 필요)`처럼 선택지와 다른 값은 빈칸으로 두고 원래 문구로 확인을 부탁합니다.
- 수정(수치·함량·날짜 오류의 자동 반영 방지):
  - `V3` 수치·함량·날짜 가드가 행의 필드 단위로 위반을 기록하고, 단문 리뷰·초장문 분해 리뷰·분해 실패 대체 경로 모두에서 파생 계산·의견 합성·저장 전에 해당 필드만 보류합니다. 원문 `ANC 420/µL`을 AI가 `ANC 240/µL`로 바꿔 `timeNote`에 넣어도 그 필드는 반영되지 않고 같은 행의 정상 필드·다른 행·기존 문서의 사용자 확정값은 보존됩니다.
  - 같은 검사라도 인용 스팬·약물·회차가 다르면 다른 값을 허용하지 않고, `500 mg`/`500mg`·`1,200`/`1200`·`µL`/`uL`·`mm³`/`µL`·`ug`/`µg` 같은 동등 표기는 통과시키며 실제 값·단위·제형·비교기호(`<`/`≤` 등, 단위 앞·뒤 표기 포함) 변경은 차단합니다. 원문에 제형 표식이 없어도 후보의 제형 표식을 검사하고, 근거 부재와 모순을 구분하며, 상대 날짜는 동의어·단위 환산과 상대 표현 직전의 실제 날짜 간격이 일치할 때만 허용하고 근거 없는 상대 날짜·무관한 날짜 조합은 차단합니다. 전체 JSON과 행을 함께 넘겨도 같은 위반을 중복 집계하지 않습니다.
  - `V3` 위반의 정규화 값과 대상 정보(행·필드·인용 스팬)를 보류·복원·재검증에 그대로 재사용해 `ANC 1,200→1,700`, `ANC 240→≤240`, `ALT 180→2,200`처럼 쉼표·비교기호·단위 표기가 달라도 같은 구조로 보류합니다. 행이 인용한 스팬 밖 다른 약물·회차의 용량은 개별 적용·일괄 적용·채팅 재적용에서도 허용하지 않고, 동일 명칭 중복 행과 순서 변경에서도 원래 행 식별자와 인용 스팬이 같은 이전 확정값만 복원합니다. 단문·분해·분해 실패 대체 경로 모두 AI 후보 `detail`/`revisedDetail`을 함께 검증하고, 보류된 표·의견·상세내용의 확인 제안은 일괄 적용에서 제외하며 적용해도 현재 표 편집을 과거 스냅샷으로 덮어쓰지 않습니다.
  - `targetedRepair`는 오류 총수만 비교하지 않고 단계·대상·인용 스팬·필드·값 기준으로 위반을 대조해 같은 행의 용량만 고치는 부분 수리·정상 필드 문구 정리·행 순서 변경은 인정하되, 다른 날짜 값·같은 이름의 다른 회차로 옮긴 오류나 안정 식별이 안 되는 중복 행은 자동 확정하지 않으며 기존 오류가 줄어도 새 사실 오류가 생기면 수리 결과를 채택하지 않습니다. 오래된 확인 제안·일괄 적용·의견·상세내용 제안도 적용 직전 현재 원문과 대조해 어긋난 필드를 보류하고 경고를 남깁니다. 확인 질문 적용은 이상반응 `timeNote` 필드를 지원합니다.
  - 용량은 산술로만 확인합니다. 원문에 없고 원문 용량을 곱해도 나오지 않는 값, 10배·단위 오류, 이름이 바로 옆에 적힌 다른 약의 용량(`합성약 A 20mg`과 `합성약 B 80mg` 중 A에 80mg)만 보류합니다. `650mg 2정씩 하루 3번`을 `3900mg`으로 적은 것처럼 원문 용량을 곱한 값은 지우지 않고 `650mg × 6`처럼 계산식을 안내합니다. `2g`과 `2,000mg`, `500/125mg`과 `625mg`을 같은 값으로 보고, 인슐린 `단위`도 확인합니다.
  - CTCAE 기준치 같은 참고 수치는 환자 관측값과 분리하고 관측값의 비교 방향·단위·값을 보존하며, 숫자만 일치하는 체중·신장은 원문에 실제 체중·신장 근거가 있을 때만 반영합니다.
  - 날짜는 산술로만 확인합니다. 원문의 날짜와 간격(`3일째`·`2주 뒤`·`다음 날`)을 더하고 빼서 나오지 않는 날짜만 보류하고, 맞지 않는 기간은 값을 유지한 채 안내합니다. 어느 약·사건의 기간인지 단어로 추측하던 규칙은 올바른 의견까지 보류해 없앴습니다. 원문의 `발열 38.9도`를 체온으로 읽습니다.
  - 정상 표현을 막지 않도록 보류 범위를 줄였습니다. `의심약 50mg`·`초회 투여 50mg`·`합성약 A정`은 원문에 있는 용량이면 통과합니다. 어느 날짜·회차의 용량인지 단어로 추측하던 규칙은 올바른 의견까지 보류해 없앴습니다. 원문 `ANC 420`에 `/µL`만 붙으면 값을 유지합니다. `Cr 1.8 mg/dL`·`ALT 655 IU/L`·`ER 내원`을 약의 용량이나 제형으로 읽지 않습니다. 상대 날짜 앞에 `환자에서`처럼 원문에 없는 말이 붙어도 실제 날짜 간격이 맞으면 통과하고, 원문의 다른 약이나 사건을 가리키면 계속 보류합니다. 채팅의 일반 표 제안이나 이미 처리·거절한 보류 카드는 재리뷰의 비교 기준으로 쓰지 않습니다. 일괄 적용에서 반영된 항목이 없으면 체크포인트와 되돌리기 기록을 만들지 않습니다.
  - 평가자가 표에 직접 적은 용량·날짜·검사값은 원문에 없어도 리뷰가 지우지 않습니다. AI가 그 값을 바꿔 제안할 때만 원문과 대조하고, 검토의견이 그 값을 인용해도 보류하지 않습니다. 표의 용량은 그 행의 약에만 속하므로 다른 약의 용량으로 쓰면 보류하고, 원문 용량을 곱한 계산값은 빈칸에만 넣어 평가자가 적은 용량을 바꾸지 않습니다. `24단위(발현 후 16단위로 감량)`처럼 값이 여럿인 칸의 일부만 AI가 바꿔도 칸을 비우지 않고 평가자가 적은 값으로 되돌립니다. 같은 약이 여러 회차로 적혀 있으면 회차마다 제 값으로 되돌리고, AI가 새로 더한 회차에 다른 회차의 용량을 옮겨 적지 않습니다. 평가자가 적은 검사값이 원문과 다르면 지우지 않고 검증 요약에 알립니다. 긴 원문에서도 표의 값을 오류로 보고 AI를 한 번 더 부르지 않습니다.
  - AI가 진단명 행과 증상 묶기를 함께 제안할 때, 표에 해당 증상 행이 없으면 진단명 행이 사라지던 문제를 고쳤습니다.
- 수정(리뷰 뒤 표의 값이 사라짐): 리뷰나 첨삭 제안을 적용할 때 AI가 빈칸이나 `알 수 없음`으로 돌려준 칸에서 평가자가 적은 값이 안내 없이 지워지던 문제를 고쳤습니다. 이상반응·의심약·병용약 표의 모든 칸(용량·횟수·간격·날짜·투여 목적·투여 조치·재투여·회복 결과·중대성·MedDRA 코드·비고 등)에 적용합니다. AI가 다른 값을 낸 칸은 지금처럼 그 값으로 바뀌고, 평가자가 비워 둔 칸과 AI가 뺀 행은 되살리지 않습니다. 채팅으로 `종료일을 지워줘`·`회복 결과를 모름으로 바꿔줘`라고 하면 그 칸은 비우고, 첨삭은 제안 카드에, 리뷰는 안내에 비운 칸을 보여 줍니다. 리뷰·교정 단추만 누른 실행에서는 칸을 비우지 않습니다. 외래 기록에 마지막 복용일이 없어도 평가자가 적은 종료일은 지우지 않으며, 추정한 날짜라고 오류로 알리지도 않습니다. AI가 횟수·간격을 `알 수 없음`으로 답하면 용량처럼 빈칸으로 둡니다. 긴 원문을 리뷰할 때 외부 AI로 보내는 표를 전송 승인 화면에 함께 보여 주고, 표에만 적힌 `보호자: 이름`도 가립니다.

## [0.1.37] - 2026-12-21

- 릴리스: `0.1.37`으로 올리고 PR #143(MedDRA LLT 원문 대조 표·문맥 해석·리뷰 표준 용어), #146(MedDRA SQLite 조회 성능·정리), #145(KOPS·PHI TS↔Rust 패리티·수동 저장 피드백), #144(미사용 코드·타입 분리 정리), #141·#142·#147(개발 지침), #148(정식 `personal-v` Latest 게시·시험판 분리), #140(README·한영 사용 가이드·리뷰 흐름도)을 반영한 `personal-v0.1.37` Windows 정식 배포를 준비했습니다.

- Windows 정식 업데이트는 설치·업그레이드와 서명 검증 후 GitHub Latest에 표시됩니다. 새 시험판은 `preview-v` 태그로 구분해 자동 업데이트에서 제외합니다.

- 개선(MedDRA SQLite 조회 성능·응답성 · #146):
  - 8자리 MedDRA 코드는 `(code, lang)` 기본키 직접 조회를 먼저 수행하고 결과가 없을 때만 기존 `LIKE` 부분 검색으로 폴백합니다. MedDRA 검색과 텍스트 임포트는 `spawn_blocking`으로 옮겨 UI 스레드 차단을 줄이고, 같은 작업공간·언어의 비동기 임포트는 티켓 순서로 직렬화해 늦게 끝난 이전 작업이 최신 결과를 덮지 않게 했습니다.
  - 캐시된 DB 재열기에서 중복 EMR DDL을 생략하고 `emr_spans.starts_doc` 열을 확인합니다. 사용하지 않는 `causality_pairs` 생성·저장과 미호출 Tauri IPC 3건을 정리하되, 레거시 `causality_pairs`가 있는 기존 DB의 케이스 삭제 정리는 유지합니다.

- 정리(미사용 코드·타입 분리 · #144):
  - 참조되지 않던 고아 파일 `src/domain/meddraRecords.ts`, 미사용 export 2건(`buildWritingExtract`, `deferClarificationQuestion`), named import만 쓰는 컴포넌트 4곳의 중복 default export를 제거했습니다. `src/types/adr.ts`를 `llm.ts`·`evaluation.ts`·`settings.ts`로 분리하고 `adr.ts`에서 재수출해 기존 import 경로를 유지합니다.
- 문서(README 간소화·한영 가이드 · #140):
  - README를 설치와 첫 보고서 중심으로 줄이고 상세 사용 가이드 `docs/guides/adr-note.md`·`adr-note.en.md`와 한영 AI 리뷰 흐름도 `review-flow.svg`·`review-flow.en.svg`를 추가했습니다. MedDRA LLT 대조 표·문맥 해석·복사·리뷰 표준 용어와 정식·시험판 배포 안내를 한·영 문서에 반영했습니다.

- 개선(MedDRA LLT 원문 대조 표 · 병원 입력용 복사 · #138 문맥 해석 · 리뷰 표준 용어):
  - 채팅·리뷰의 모든 MedDRA 결과를 결과 수와 무관하게 **원문 · 한글 LLT명 (8자리 코드) · 영문 LLT명** 표로 표시합니다. 원문은 입력한 용어·구절·직접 조회한 코드 또는 리뷰 근거 구절을 그대로 인용해 정도·약어·부정·의증 표현을 보존하고, 같은 LLT 코드의 한·영 레코드를 로컬 사전에서 짝지으며 한 언어만 설치된 DB는 `한글명 미등록`/`영문명 미등록`으로 표시합니다. 한글명만으로 구별되지 않는 복수 코드는 병합·자동 확정하지 않고 비교·선택하게 하며 상위 PT·부가 정보는 접힌 `상세`로 둡니다.
  - 각 행 오른쪽의 겹친 문서 모양 SVG 아이콘은 한글명과 8자리 코드가 표시된 행에서 `한글 LLT명 (코드)`만 복사하고(사전 미연결 시 저장된 한글명·코드가 있는 `확인 필요` 행 포함, 한글명이나 코드가 없으면 이유와 함께 비활성화) 잠시 체크 아이콘으로 바뀝니다. 표 상단의 목록 아이콘은 확정 항목을 한 줄씩, 표 아이콘은 `구분 · 대상 약물(해당 시) · 한글명 (코드) · 영문 LLT명`을 탭과 줄바꿈으로 복사하며 미확정·한글명 미등록 제외 건수를 알립니다. 원문은 어떤 복사값에도 포함하지 않습니다.
  - #138 문맥 해석: 단순 용어·명확한 목록·직접 입력 8자리 코드는 기존 로컬 조회를 유지하고, 섹션 헤더·정도 수식어·검사 결과·부정/의증이 섞인 임상 입력은 한 줄이어도 원문 전체·요청·원문 구간 ID를 저추론 AI 한 번에 보내 개념·역할·수식 관계·근거 구간·검색어를 판단하게 했습니다. 응답의 spanId와 실제 인용을 검증해 배열 순서로 연결하지 않고, 모델이 쓴 숫자 코드는 무시하며 모든 코드·상위 PT는 로컬 DB에서 검증합니다. 모델은 `lookup`/`defer`/`context`/`exclude`를 표현하고 제외 항목은 후보로 되살리지 않으며, 실패·취소 시에는 원문별 `확인 필요` 행만 남깁니다. 날짜·빈칸 확인과 MedDRA 코드·판단 요청이 함께 오면 로컬 결과를 합치거나 남은 요청의 문맥으로 첨부합니다.
  - 리뷰 우측 `MedDRA 표준 용어` 카드를 **진단명 · 과거력 · 의심약별 투여목적 · 병용약별 투여목적 · 이상반응** 그룹으로 정리하고 모든 그룹에 같은 표·복사 아이콘을 적용했습니다. 현재 진단 필드·각 약물의 `indication`·이상반응 행과 본문·원시 EMR·원본 본문의 근거를 단문·장문 리뷰 모두에서 확인하며, 투여목적은 원문에 명시된 대상 약물을 표시하고 같은 코드라도 원문·대상 약물·역할이 다르면 각각 유지합니다. 새로 찾은 진단명·과거력·투여목적은 표시·복사 대상이며 기존 `이상반응 표에 적용` 동작에 연결하지 않습니다. 탭 전환·복사는 로컬 사전 조회만 사용하고, 원문·진단·투여목적 수정·약물 행 삭제·정렬·재리뷰·저장 후 재열기에서 이전 코드를 남기지 않습니다.
  - 구현·테스트: [LLT 표·복사 UI](src/components/meddra/MeddraLltTable.tsx), [리뷰 표준 용어 패널](src/components/meddra/MeddraStandardTermsPanel.tsx), [MedDRA 표 행·복사 로직](src/domain/meddraTable.ts), [문맥 해석·검증](src/workspace/meddraContextLookup.ts)·[해석 검증](src/workspace/meddraInterpretation.ts)·[사전 행 구성](src/workspace/meddraRowBuilder.ts), [리뷰 근거 추출](src/workspace/meddraReviewExtraction.ts)·[리뷰 행 파생](src/workspace/meddraReviewTerms.ts), [채팅 라우팅](src/domain/meddraRequest.ts)·[채팅 분기](src/workspace/ai/chatMeddraBranch.ts), 단위·통합 테스트 `meddraTable.test.ts`, `meddraContextLookup.test.ts`, `meddraChatFlow.test.ts`, `meddraLltTable.test.tsx`, `meddraReviewTerms.test.ts`, `meddraReviewPanel.test.tsx`, `meddraReviewWorkflow.test.ts`, 브라우저 테스트 [meddra.spec.ts](tests/browser/meddra.spec.ts).

- 수정(MedDRA 확정·검증 기준 통일 — #138 코드 리뷰 후속):
  - 자동 매핑이 동일 공식명의 복수 코드를 사전 순서와 무관하게 확정하지 않고 비워 두며, 영문 전용 DB의 자동 태그에 영문명을 한국어명으로 넣지 않습니다. 자동 생성 태그(`source: 'auto'`)는 삭제된 이상반응이나 과거 저장값에서 확정 근거로 재사용하지 않습니다.
  - 로컬 사전 등재, 같은 코드의 공식 한·영 명칭, 현재 원문과 일치하는 근거를 분리했습니다. 사전에 없는 AI 응답 코드·과거 태그·현재 원문과 불일치하는 저장 코드 힌트는 문서 값을 보존하되 `확인 필요`로 표시하고 확정 항목 일괄 복사에서 제외합니다. 각 행 복사 버튼은 한글명과 8자리 코드가 모두 있는 행(사전 미연결 시 저장된 한글명·코드가 있는 `확인 필요` 행 포함)에서 `한글명 (코드)`를 복사하며, 한글명이나 코드가 없는 행(영문 전용 DB·사전 미등록 코드 등)은 비활성화합니다. 의심약·병용약 투여목적을 수정하면 A4 표의 종전 코드를 지우고, 저장된 코드 힌트가 현재 원문 명칭과 다르면 무시한 뒤 원문을 다시 조회합니다.
  - 리뷰 근거는 인용 주변 문맥을 저장해 원문을 부정문으로 바꾸면 이전 확정을 무효화하며, 투여목적은 대상 약물이 실제 인용·구간에 명시된 경우에만 확정합니다. 저장된 모델 용어도 코드·공식 명칭·문맥을 재검증하고, 재조회 중에는 이전 행의 복사·표 적용을 막습니다.
  - 구조화 진단·투여목적의 쉼표·등급 수식어(`Reflux esophagitis, minimal`, `grade A`)는 원문을 보존한 채 검색 변형으로만 쓰고 부정문은 확정하지 않습니다. 모델 부분 인용은 원문 문맥으로 펼쳐 `확인 필요`로 낮추고 명시적 제외와 응답 누락을 구별합니다. 복합 판단 요청은 빈 줄 유무와 관계없이 직접 조회로 가로채지 않고 판단 문구를 검색어로 조회하지 않으며, 문맥 입력 속 사용자 명시 8자리 코드는 모델과 무관하게 로컬 DB에서 검증합니다.
  - 우측 패널 스크롤 안에서 `MedDRA 표준 용어` 카드가 flex 축소로 잘리지 않도록 `flex-shrink:0`을 적용하고, 브라우저 테스트에서 카드 높이와 자동 매핑 표·영문 전용·미등록 코드 화면 캡처를 확인합니다.
  - 구현·테스트: [공용 확정 증거 규칙](src/domain/meddraEvidence.ts), [확정 회귀 테스트](src/__tests__/meddraConfirmationRegression.test.ts), [브라우저 자동 매핑·선택·복사·수정·삭제·재열기](tests/browser/meddra.spec.ts).

- 수정(KOPS 금지약어·PHI 가명 이름 TS↔Rust 패리티 · 수동 저장 피드백):
  - `10U`·`10 u`·`.5U` 같은 인슐린 단위와 `qd`·`Q.D.`·`q.d.`·`q.o.d.`·`qod` 표기를 TS와 Rust가 같은 경계 규칙으로 감지하고, 실제 원문 표기를 보존해 안전 문구로 치환합니다. `10 Unit`·`10u/L`·`50mcg`·`eqd`·`squad`·`q.d.s` 같은 안전 표기는 오탐하지 않습니다.
  - 환자·보고자·보호자 이름의 한글 자모 마스킹(`김ㅇㅇ`, `박ㅇㅇ`)을 TS와 Rust 미리보기·마스킹·복원이 동일하게 처리하고, 한글 단어 안의 자모 조각은 이름으로 수집하지 않습니다. 참조 0건 미사용 export `resolvePhiApprovalProvider`를 제거했습니다.
  - 자동 저장이 켜진 상태에서 편집 직후 수동 `저장 (Ctrl+S)`을 눌러도 대기 중인 자동 저장과 같은 내용을 중복 저장하지 않고 `저장했습니다.`를 표시합니다. 저장 중 다시 편집해 새 자동 저장이 시작되면 조용히 끝내지 않고 `저장 중 변경된 내용이 있습니다. 최신 내용을 확인해 주세요.`를 표시합니다.
  - 구현·테스트: [금지약어 규칙](src/utils/ruleEngine.ts), [Rust 금지약어](src-tauri/src/clinical/kops.rs), [PHI 마스킹](src/utils/phiMask.ts)·[Rust PHI](src-tauri/src/clinical/phi.rs), [저장 작업공간](src/workspace/useCaseWorkspace.ts), [저장 회귀 테스트](src/__tests__/caseWorkspacePersistence.test.tsx), [공유 PHI 사례](src-tauri/tests/fixtures/phi-cases.json).

## [0.1.36] - 2026-12-18

- 릴리스: `0.1.36`으로 올리고 PR #136(인과성 유연 추론 지침, 상세내용 메타 라벨 정리, 적대적 회귀 테스트)을 반영한 `personal-v0.1.36` Windows 배포를 준비했습니다.

- 개선(인과성 유연 추론 지침 · 상세내용 메타 라벨 벗기기 · 적대적 회귀 테스트):
  - `src/domain/causalityScoring.ts`(`CAUSALITY_SCALE_GUIDANCE_RULE`)에 공식 가이드라인(WHO-UMC·한국형 v2.0·Naranjo 1981) 기준에 맞춘 판단 지침을 보강했습니다: 정규 오더 vs 실제 투약/자가중단 충돌 시 실노출 우선, 선후 명시 시 달력 날짜 미기재 존중, 지연 발현의 Naranjo Q3 특이 길항제 예외, 대증처치 혼재(2번/Q3)와 강력 비약물 대체원인(5번/Q5) 축 분리.
  - `src/utils/detailDistill.ts`(`sanitizeClinicalDetail`)가 `## 임상 경과 요약`·굵은/줄 시작 메타 접두어(`**요약:**`, `근거:`)·순수 행정 괄호를 제거하고, 문장 중간 `(근거: ...)`/`(추정: ...)`은 콜론 앞 라벨만 벗겨 임상 수치·시점과 괄호를 보존합니다.
  - `src/__tests__/adversarialCausalityFlexibility.test.ts`(10개 시나리오)를 추가해 모순·모호 사례에서 결정론 가드와 LLM 유연 추론 경계를 검증했습니다.

## [0.1.35] - 2026-12-18

- 릴리스: `0.1.35`로 앱/인스톨러 버전을 올리고 PR #134(2단계 쓰기 → 리뷰 직행, 크롬형 리뷰/교정 탭, 질문 블로킹 해제, 무주석 H.1 6요소 상세내용 정리)을 반영한 `personal-v0.1.35` Windows 배포를 준비했습니다.
- 개선(2단계 쓰기 → 리뷰 흐름과 우측 패널 크롬형 `[ 리뷰 ]`/`[ 교정 ]` 탭):
  - A4 단계 필을 `① 쓰기` → `② 리뷰` 두 개로 정리하고, `① 쓰기` 주 버튼을 `리뷰 →`로 바꿔 `① 쓰기 → 리뷰 →`가 중간 단계 없이 바로 리뷰를 실행하게 했습니다. `② 리뷰` 도구줄은 `글 위 제안 N건`(교정 제안이 있을 때만)·`KAERS 8탭 도우미`·`다시 리뷰`만 표시합니다.
  - 우측 분석 패널 헤더(기존 1줄 높이 유지)를 크롬형 `[ 리뷰 ]`/`[ 교정 ]` 탭으로 구성했습니다. 미적용 교정 항목이 있으면 `교정 N`을 표시하고, `교정` 탭을 열기만 해서는 AI를 호출하지 않으며 금지약어·표준 의학용어·MedDRA 표준 용어·예외 단어를 즉시 보여 줍니다. AI 문장 교정은 `교정 실행`/`다시 교정`을 눌렀을 때만 실행합니다. `교정` 탭 전용 UI는 `ProofreadTabPanel`으로 분리했고 리뷰 탭에서도 KOPS 금지약어 경고와 MedDRA 표준 용어를 확인할 수 있습니다.
  - `3. 상세내용` 헤더 배지를 `원문`/`본문`으로 정리하고, `rawEmr`/`originalDetail`과 본문이 다를 때 `원문 복원` 버튼을 표시합니다.
  - 구 저장 문서의 `lastStep: 2`는 리뷰 단계(3)로 정규화하며(저장 JSON 형식 유지), 미적용 교정 항목이 있으면 `교정` 탭을 자동으로 엽니다. 문서 목록 단계 라벨은 `쓰기 중`/`리뷰 완료`로 통일했습니다.
  - 채팅 스코프 라벨을 `쓰기`/`교정`/`리뷰`로, A4·교정 탭·채팅·진행 표시의 `첨삭` 문구를 `교정`으로 통일했습니다. 확인 질문 푸터는 리뷰 문맥에서 `답변 반영 · 다시 리뷰`, 교정 문맥에서 `답변 반영 · 다시 교정`을 씁니다.
- 개선(무주석 ICH E2B(R3) H.1 상세내용 정리와 비파괴 자동 반영):
  - 신규 `src/utils/detailDistill.ts`가 원시 EMR과 사용자 서술문을 0-LLM으로 판별(`classifyDetailSource`)하고, H.1 6요소 순수 임상 한국어 정리 지시(`DETAIL_H1_RULES`)와 명시적 메타 주석만 제거하는 `sanitizeClinicalDetail`, 6요소 누락 점검 `auditDetailH1Coverage`를 제공합니다. 일반 임상 괄호(`(정상치 0-40)`, `(eGFR 38 mL/min)`, `(2026-03-12 시작)`, `(중단 후 3일째 호전)`)와 `[PATIENT_n]`·`[REG_n]`은 보존하고, `## 요약`처럼 메타 제목만 있는 마크다운 제목 줄은 통째로 제거합니다.
  - 최초 리뷰에서 미정리 원시 EMR일 때만 정리본을 자동 반영하고, 반영 전 `rawEmr`·`rawEmrLocked`·`originalDetail`을 잠근 뒤 `상세내용 자동 정리 전` 복원 지점과 Undo 스택을 남깁니다. `다시 리뷰`·이미 정리한 문서·사용자 서술문은 본문을 덮어쓰지 않고 정리 제안만 `교정` 탭에 표시합니다. 단문·장문 리뷰 파이프라인 모두 추가 LLM 호출 없이 `detail`을 요청·파싱합니다.
- 개선(질문 블로킹 해제와 사후 안전 표시):
  - 리뷰를 막던 `리뷰 전 확인` 모달(`reviewGate`)과 Promise 대기를 제거했습니다. 미확인 질문·날짜 공백·평가 관점 비교 카드/What-If·H.1 누락은 `VerificationSummaryCard` 상단의 조용한 `가정 · 예외` 칩으로 표시하고, 클릭 시 질문 카드나 A4 뒷면 원문 스팬으로 이동하며 `답변 반영 · 다시 리뷰`로 재평가합니다.
  - `KaersModal`은 미확정 `attribution` 질문, SAE 미확인 이상반응, V5 치명 검증 오류가 있으면 상단에 비차단 1줄 경고 배너를 표시합니다.
- 테스트·문서: `src/__tests__/detailDistill.test.ts`를 추가하고, 변경된 2단계 흐름·크롬형 교정 탭·용어에 맞춰 Vitest와 Playwright 스펙, `docs/development-wiki/workspace.md`, `README.md`, `README.en.md`를 갱신했습니다.

## [0.1.34] - 2026-12-17

- 릴리스: `0.1.34`로 앱/인스톨러 버전을 올리고 PR #132(A4 원문 보기 토글·5종 전환 모션·무경계 오로라·다이나믹 아일랜드·질문 카드 개선)을 반영한 `personal-v0.1.34` Windows 배포를 준비했습니다.
- 개선(A4 작업 공간 UI/UX 6종 — 원문 전환 통일·질문 카드·대기 표시):
  - `원문 보기`/`보고서로 돌아가기`를 A4 바깥 상단 정중앙의 단일 공용 토글 알약 버튼으로 통일하고(뒷면 활성 시 인디고 강조), `EmrOriginBackFace` 내부 좌상단 돌아가기 버튼은 기본 숨김(`showInlineBack = false`)으로 바꿨습니다. 작성·첨삭·리뷰 어느 단계에서도 `rawEmr` 또는 첨삭·리뷰 단계에 보존된 `originalDetail`이 있으면 같은 위치에 표시합니다.
  - 원문 뒷면 항목 카드를 완전 직각(`border-radius: 0`)과 타이트한 간격(`gap: 3px`, `padding: 5px 9px`, 줄간 1.42)으로 조정하고, 제외됨을 차분한 로즈 계열(좌측선 `#d43f5e`, 배경 `#fff5f7`, 사유 `#be123c`, 본문 `#734954`)로 표현하며 필터 탭도 같은 톤으로 맞췄습니다.
  - 세로축 180° 3D 뒤집기를 제거하고 `UiSettings.originTransition`(`deck` 기본, `peel`, `slide`, `lift`, `hinge`)을 추가했습니다. `설정 → 자세한 설정 → 화면 · UI/UX`에서 전환 모션을 선택하고 즉시 미리 보며 저장할 수 있고, 예전 저장 설정은 `deck`으로 안전하게 정규화됩니다. `prefers-reduced-motion`과 인쇄 보호 규칙을 유지합니다.
  - A4 아우라 캔버스 여백을 128px로 넓히고 캔버스 외곽 52px `destination-in` 소프트 페더 마스크를 적용해 `mist`·`shards`·`wave` 모두 사각 캔버스 경계 잘림을 없앴습니다.
  - 응답 대기 상태(`A4WorkStatus`)를 테두리 없는 글래스 다이나믹 아일랜드로 바꾸고 인디고 레이더 펄스 점, 진한 인디고 `응답 대기 중...` 배지, 경과 시간 칩, 하단 프리즘 글로우 쉬머 바를 적용했습니다.
  - 확인 질문 도크 카드에 다층 그림자와 또렷한 보더를 적용하고, 질문·선택지 문장에서 사례 약물명(`suspectRows`·`concomRows`)은 파란색(`#2563eb`), 이상반응명(`adrRows`)은 붉은색(`#dc2626`) 굵은 글자로만 강조하는 `highlightQuestionText` 유틸을 추가했습니다(범례·경과·조치 강조 없음). 질문이 2건 이상이면 답변 여부와 무관하게 `‹ 이전`/`다음 ›` 버튼으로 이동하며 첫·마지막 질문에서 경계를 비활성화합니다.

- 수정(A4 화면 버그 2건·대기 배지 대비·보류 질문 큐 정리):
  - `peel` 전환의 `originPeelUnder` 마지막 프레임을 `opacity: 0`으로 정리하고 `A4FlipFrame`이 전환 애니메이션 종료(`animationend`) 뒤 모션 상태를 `idle`로 되돌려 어두워진 앞면 보고서가 뒷면 뒤에 남지 않게 했습니다. `prefers-reduced-motion`에서는 애니메이션 없이 즉시 `idle`로 전환합니다.
  - A4 아우라 `measureAuraBox`의 오른쪽 여백을 `pane.clientWidth`와 현재 보이는 오른쪽 경계 안으로 클램프하고 `.doc-pane`에 `overflow-x: hidden`을 적용해 좁은 창에서 AI 작동 중 가로 스크롤바가 생기지 않게 했습니다.
  - 응답 대기 배지 `.a4-work-waiting`을 연한 라벤더 대신 진한 인디고 배경(`#3c398e`)과 흰 글씨(`#ffffff`) 알약 배지로 강화했습니다.
  - 확인 질문 큐가 보류(`deferred`) 질문을 도크 총 건수(`1/N`)와 `‹ 이전`/`다음 ›` 탐색에서 제외하고, 보류되지 않은 open/reopened와 현재 세션에서 탐색·응답한 질문만 유지하도록 정리했습니다.

- 검증(Windows 11 Enterprise x64 · Node.js 22.23.5):
  - `npm run verify -- frontend`(114개 파일 1,218건, 타입·린트·경계·파일 크기·빌드), `npm test`(114개 파일 1,218건), `npm run build`, `node scripts/check-docs.mjs`, `node scripts/file-size-guard.mjs`, `npm run verify -- ui`(Playwright 21건)를 통과했습니다. Chromium에서 합성 사례로 `peel` 전환 종료 뒤 앞면 투명 정리, 좁은 문서 영역의 아우라 가로 넘침 없음, 인디고 대기 배지, 질문 `‹ 이전`/`다음 ›` 이동을 확인했고, 설치된 WebView2·데스크톱 앱에서의 확인은 실행하지 않았습니다.

## [0.1.33] - 2026-12-17

- 릴리스: `0.1.33`로 앱/인스톨러 버전을 올리고 PR #130(LLM 문항별 체크리스트 인과성 평가·결정론 배점·안전 울타리·조용한 UX)을 반영한 `personal-v0.1.33` Windows 배포를 준비했습니다.
- 추가·수정(인과성 평가 전환 — LLM 문항별 체크리스트 + 결정론 배점·안전 울타리 + 조용한 UX):
  - PR #129의 단일 병용약 단독설명 축과 `interactionContribution` 3상태 축은 PD 상가 상호작용(한국형 4번 +2 vs Naranjo Q5 -1)을 표현하지 못하고 정규식·매직 스트링 부채를 늘리므로 닫고, LLM이 원문·문헌 문맥으로 한국형 v2.0 8문항·Naranjo 10문항(`korItems`·`naranjoItems`)과 문항별 1줄 사유를 채우며 결정론 코드(`src/domain/causalityScoring.ts`)는 공식 배점 화이트리스트 스냅·공식 척도 재합산·`locked` 문항 단위 병합으로 경량 모델의 비공식 점수·산술 오류·누락 문항을 보정합니다.
  - V1·V3·V6와 Rust 오프라인 규칙 SSOT(`causality.rs`·`causality_temporal.rs`)는 그대로 두고, AI 등급 가드는 객관적 모순 5종(재투여/특이검사 없는 `Certain`, 시간 역전, 기록 부재, 중단 후 호전 없음·단독 대체원인, AI 자기모순)만 하드 차단합니다. V5는 규칙 자기검증을 유지하고 AI 판정은 `missing_supplementable`/`plausible_window_only`의 `Possible`과 대체원인 미상을 error 대신 비교 카드·경고로 전달합니다.
  - `temporalFacts.ts`의 병용약·비약물 유발 정규식에서 `기여`·`감별 필요` 오탐 단어를 제거하고, 프롬프트에 평가 도구 표시 설정과 무관한 `korItems`·`naranjoItems` 작성, 한국형 v2.0 8문항·Naranjo 10문항 공식 라벨, 공식 척도 기준(한국형 4번 +2/-3/0 vs Naranjo Q5 +2/-1/0), 비약물요인 5번 기준, 질문 최대 2건 억제 지침을 추가했습니다.
  - 쌍별 평가에 접힌 `KorItemList`를 추가하고 `AI 추정 · 근거 확인 필요` 반복 경고 셀을 제거했으며, 검증 요약 카드는 `보수적 규칙 계산`·`AI 임상 판단`·`평가 관점 참고`의 중립 문구와 오류가 없을 때의 초록 점을 사용합니다.
  - `evalChecklist.ts`의 요약 포맷 함수 4개를 `causalityRules.ts`로 옮겨 재수출하고, 신규 합성 회귀 테스트 `aiCausalityScoring.test.ts`(8개 시나리오)를 추가했습니다.
- 수정(PR #130 리뷰 후속 — 장문 AI 체크리스트 연결 · 회복 근거 범위/부정 처리 · 잠금 문항 출처 분리 · 특이검사 예외 · 검증 중복/오경고 정리):
  - `promptStages.ts` `buildStepCPrompt`가 Step A `pairEvals`와 `causalityScoring.ts`의 공유 공식 8/10문항 라벨·척도 지침을 전달하고 `causality.pairs[]`(`who`·`korItems`·`naranjoItems`) 스키마를 요청합니다. `longEmrPipelineSupport.ts` `parseStepCReply`가 `aiWho`·`aiPairs`를 파싱하며 Step C 수리 응답이 `pairs`를 생략하면 기존 `aiPairs`를 유지하고 `LongEmrPipelineOutput`으로 반환합니다. `reviewReplySpans.ts` `buildReviewPairs`가 정규화된 `term`·`drug`으로 AI 쌍의 `who`·`kor`·`naranjo`·`ctcae`·`korItems`·`naranjoItems`를 병합하고 `buildParsedReview`가 `causality.who`에 `aiWho || ruleEval.who`를 전달해 장문 분해 리뷰도 단문과 같은 결정론 스냅·5종 가드를 거칩니다.
  - 회복 근거 판정을 `isPositiveRecoveryOutcome`(부정·미상 우선)으로 통일하고 `hasExplicitRecoveryEvidence`에 `not improved`·`no recovery`·`회복실`·과거력 문맥 배제를 추가했습니다. `pairEvaluation.ts`는 `selectPairScopedDetail`과 outcome 판정으로 쌍 범위만 보고, `longEmrPipelineSupport.ts`의 `hasRowOrSpanRecoveryEvidence`는 현재 이상반응 outcome과 연결/활성 스팬에서만 과거력·부정·예정·미투약 스팬을 제외해 회복 근거를 계산하며, 단문 리뷰 V5는 이전 표가 아닌 새 응답 `rows.adrRows`를 사용합니다.
  - `sanitizeAndScoreAiChecklist`가 잠금·폴백 병합 전 AI가 제출한 비잠금 슬롯만 담은 `aiAuthoredItems`를 반환하고 `assessAiCausalityUpgrade`의 자기모순 판정은 이 배열만 사용해 사용자 잠금·규칙 폴백 문항을 AI 판정으로 오인하지 않습니다. 같은 등급 자기모순 차단 메시지는 "체크리스트 근거와 모순됩니다… 규칙 평가표로 대체했습니다"로 바꿨습니다.
  - 사용자가 한국형 8번(특이적인 검사)을 +3으로 직접 잠근 경우에만 `specificTestPositive` 예외가 활성화되도록 `hasLockedKorSpecificTestPositive`를 연결하고, 미잠금 AI 8번 +3만으로는 `Certain`을 허용하지 않습니다. V5 AI 분기의 시간 역전·보완 불가 일반 temporal 오류 중복을 제거하고, Naranjo 가드는 체크리스트 정화·재합산 요약과 최종 평가표를 비교해 일치 시 오경고를 내지 않으며, `resolveSlot`은 `Q5.` 같은 Q 접두어 라벨도 공식 슬롯으로 인식합니다.
  - 신규 합성 회귀 테스트 `src/__tests__/aiCausalityReviewFixes.test.ts`(13개 시나리오)를 추가했습니다.
- 수정(PR #130 재리뷰 후속 — 희소 체크리스트 위치 폴백 · 부정 호전 정규화 · 단일 쌍 8번 잠금·V5 동기화 · 축약 약명 1:1 매칭 · 상대 날짜 회복 · 부분 수리 병합 · 별도 회복 스팬):
  - `hasChecklistSelfContradiction`의 위치 폴백을 8문항 전체·번호 미해석 라벨일 때만 허용해 잠금으로 빠진 5~7번이 다른 문항 점수를 오인하지 않게 했고, `normalizeOutcome`이 `호전 없음`·`호전되지 않음`·`미호전`을 `회복되지 않음`으로 정규화합니다.
  - 사례 요약 8번 +3 잠금은 활성 이상반응 1건·후보 쌍 1건·활성 의심약 1건 이하의 단일 쌍 사례에서만 `specificTestPositive`로 인정하고 단문 리뷰 V5 facts에도 같은 기준으로 동기화했습니다. `reviewReplySpans.ts`는 축약 약명 AI 쌍을 같은 이상반응의 기존 쌍이 정확히 1건이고 함량이 호환될 때만 병합하며, 이미 대응하거나 모호한 AI 쌍을 별도 쌍으로 중복 추가하지 않습니다.
  - `hasExplicitRecoveryEvidence`의 상대 날짜 배제를 `\d+\s*년\s*전`으로 좁혀 `3일 전` 발생 발진의 회복 기록을 보존했고, `parseStepCReply`는 정규화 `(term, drug)` 키로 부분 수리 응답을 기존 쌍·생략 필드와 병합합니다. `hasRowOrSpanRecoveryEvidence`는 연결 스팬에서 회복이 없으면 같은 이상반응 용어를 언급하는 활성/플래그 스팬(단일 이상반응의 주어 없는 경과 문장 포함, 다른 주어·과거력·부정·예정·미투약·접힘 제외)도 확인합니다.
  - 신규 합성 회귀 테스트 `src/__tests__/aiCausalityEdgeFixes.test.ts`(10개 시나리오)를 추가했습니다.
- 수정(PR #130 마감 리뷰 후속 — 축약 약명 교차 매칭 · 회복 절 주어 · 회복실 문맥 · 장문 V5 잠금 · 부분 수리 병합):
  - `reviewReplySpans.ts`는 유일하게 일치하는 기존 쌍이 현재 `base` 자신일 때만 축약 약명을 병합하고, 실제 병합된 AI 쌍을 `usedAi`로 추적하며 `matchesBasePair`에 함량 호환을 적용해 이미 병합됐거나 모호한 AI 쌍만 중복 추가에서 제외하고 미병합 유효 쌍은 보존합니다.
  - `hasRowOrSpanRecoveryEvidence`가 스팬 전체가 아닌 절 단위로 회복 문장을 검사하고 한국어 조사(은·는·이·가)와 영문 주어(`Nausea resolved` 등)를 대조해 `발진 지속, 구역은 회복됨`·`구역이 호전됨`·`Nausea resolved`를 제외하면서 `발진 호전됨`·`중단 후 호전됨`은 허용합니다. `hasExplicitRecoveryEvidence`는 절에서 `회복실`만 제거한 뒤 회복 키워드를 검사해 `수술 후 회복실 경유`는 막고 `회복실에서 발진이 소실됨`은 인정합니다.
  - `runLongEmrPipeline`이 선택 입력 `lockedKorItems`를 받아 단일 쌍에서 사례 요약 8번 +3 잠금을 V5 facts에 동기화하고 `reviewAiCall.ts` 분해 호출부가 이를 전달합니다. `mergeStepCPairs`는 부분 수리 응답의 축약 약명이 이전 쌍의 같은 이상반응·유일 약명 일치(+ 함량 호환)일 때 기존 키에 병합합니다. `aiCausalityEdgeFixes.test.ts`에 5개 회귀 시나리오(총 15개)를 추가했습니다. CodeRabbit 아키텍처 소견 ①(AI·사용자 표의 `adr.outcome` 회복 값을 원문 정규식 일치 없이 인정)은 수치 정상화 등 실제 EMR 경과와 사용자 표 수정을 반영하는 의도된 동작으로 현행 유지합니다.
- 검증(Windows 11 Enterprise x64 · Node.js 22.23.5):
  - `node scripts/file-size-guard.mjs` 통과(433개 파일, `evalChecklist.ts` 651→629줄, `RightPanel.tsx` 1027→1024줄, `temporalFacts.ts` 548줄 유지, `longEmrPipeline.ts` 498→494줄, `reviewAiCall.ts` 522줄 유지; 신규 `causalityScoring.ts` 196줄·`aiCausalityReviewFixes.test.ts` 713줄), `node scripts/check-docs.mjs` 통과, `VITEST_MAX_WORKERS=1 npm run verify -- frontend`(110개 파일 1,182건, 타입·린트·경계·파일 크기·빌드), `npm run verify -- rust`(Rust 175건 통과·기존 무시 6건, `causality_state_space` 5건 포함, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), `node --test scripts/quality-check.mjs`(40건), JetBrains MCP `lint_files`·`get_file_problems` 오류 0건, `git diff --check`를 통과했습니다.
  - 로컬 빌드 앱(`src-tauri/target/release/adr-note.exe`, Ollama Cloud `deepseek-v4.1-flash:1214`)에서 공개 강의·합성 상호작용 사례와 이전 로컬 케이스로 2트랙 블랙박스 검증을 수행했고, 리뷰 후속 수정 뒤 5종 모순·경계 시나리오를 다시 재현했습니다(원문·식별자·약물명·수치는 PR 본문에 익명 지표로만 기록). 테스트 문서 17건과 후속 15건 및 연결 EMR 행을 트랜잭션 삭제해 기존 사용자 문서 63건 무변경, `PRAGMA integrity_check=ok`, `settings.json`·`style_rules.md` 해시 원복을 확인했습니다.
  - CodeRabbit 재리뷰 후속(결정론 수정)에서도 같은 검사를 다시 통과했습니다: `node scripts/file-size-guard.mjs`(434개 파일, `temporalFacts.ts` 548줄·`reviewAiCall.ts` 522줄·`longEmrPipeline.ts` 494줄 유지, 신규 `aiCausalityEdgeFixes.test.ts` 401줄), `node scripts/check-docs.mjs`, `VITEST_MAX_WORKERS=1 npm run verify -- frontend`(111개 파일 1,192건), `npm run verify -- rust`(Rust 175건 통과·기존 무시 6건, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), `node --test scripts/quality-check.mjs`(40건), JetBrains MCP `lint_files`·`get_file_problems` 오류 0건, `git diff --check`를 통과했습니다.
  - 마감 리뷰 후속(결정론 수정)에서도 `node scripts/file-size-guard.mjs`(434개 파일, `temporalFacts.ts` 548줄·`longEmrPipeline.ts` 494줄·`reviewAiCall.ts` 522줄 유지, `aiCausalityEdgeFixes.test.ts` 509줄), `node scripts/check-docs.mjs`, `VITEST_MAX_WORKERS=1 npm run verify -- frontend`(111개 파일 1,197건, 타입·린트·경계·파일 크기·빌드), `npm run verify -- rust`(Rust 175건 통과·기존 무시 6건, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), `node --test scripts/quality-check.mjs`(40건), JetBrains MCP `lint_files`·`get_file_problems` 오류 0건, `git diff --check`를 통과했습니다.

## [0.1.32] - 2026-12-17

- 릴리스: `0.1.32`로 앱/인스톨러 버전을 올리고 PR #127(중립 가이드라인·초장문 EMR 파이프라인, A4 3D 원문 보기 UI, KrLaw 결정론 검증)을 반영한 `personal-v0.1.32` Windows 배포를 준비했습니다.
- 수정(실사용 결과 점검 후속 — 시간 선후관계 추출 · 쌍별 약물 매칭 · 일시 검증 · CTCAE 오탐 방어):
  - `temporalFacts.ts`가 `처방받은 뒤`/`추가 후` 등 한국어 처방-발현 경과와 `adr.timeNote` 관찰 일자를 반영하되 시간 불명 부정 절을 제외해 `Conditional` 오판을 막고, 분해 리뷰 Step B 판정이 최종 평가와 같은 본문·문헌(`provisional`)을 사용하도록 통일했습니다.
  - `pairEvaluation.ts`가 괄호 성분·제형 수식어가 포함된 약물명(`약물A (generic)` ↔ `약물A 10mg`)을 부분 문자열·용량 충돌 가드를 유지한 채 정확히 짝짓고, `buildStepAPrompt`/`buildParsedReview`가 다제 의심약·이상반응 쌍 연결(`causality.pairs`)을 전달해 행별 `미평가` 누락을 방지합니다.
  - `dateValidation.ts`가 `YYYY-MM-DD HH:MM` 일시 형식을 약물/발현 일시로 유효 인정·비교하고(`isValidIsoDate`는 기존 `YYYY-MM-DD` 엄격 검사 유지), `severityInference.ts`는 과거력/`r/o` 문맥의 에피네프린·아나필락시스 언급으로 현 사안이 `CTCAE G4`로 오분류되지 않게 가드했으며, `longEmrPipeline.ts`는 Step C 검토의견에 누출된 `(S....)` 내부 스팬 ID를 제거합니다.

- 수정(CodeRabbit 리뷰 후속 — 원문 보기 접근성 · 비동기 경합 · 검증·규칙 건전성 보강):
  - A4 뒤집기에서 비활성 면을 `inert`로 Tab 탐색에서 제외하고 전환 시 해당 면으로 포커스를 옮기며, 원문 뒷면은 400개 초과 항목을 더 볼 수 있고 문서 전환 뒤 이전 큐레이션·재조회 완료가 새 문서 UI를 갱신하지 않게 했습니다. 검증 요약의 등급 충돌 항목은 약물과 이상반응을 함께 표시합니다.
  - 보완 원문 스팬 매칭에 영문 단어 경계와 부정 약물 스팬 제외를 적용하고, 단문 리뷰 근거 복원이 보고서 파서와 같은 `adr-update` 블록을 선택하며 null 행·근거 항목을 검증하게 했습니다. 장문 파이프라인은 수리 후 V1 차단 행을 Step B 전에 제외하고, 보완 근거 추가 뒤 최종 V1을 재검증하며, 의견 합성 실패를 오류로 전달하고 사용자 리뷰 지시·문헌 조회 건너뛰기를 단계 프롬프트와 조회에 반영합니다.
  - V5 불변식을 등급 범주 직접 비교·대체 원인 미상·검토의견 명시 등급까지 확장했고, V6는 정규화 인용 ID 일치, 불일치·미존재 감사 위반, MedDRA 부분 조회 실패 구분(미등록 오탐 방지)을 적용했습니다. 규칙 컴파일러는 겹치는 분량 범위·다른 대상 포함/제외 비교·금지 목록 분류·극단 분량 경계를 보정하고, 같은 목록에서 충돌한 상위 규칙이 하위 규칙을 제거하지 않게 하며 추가 지시가 있는 규칙은 가려짐으로 버리지 않습니다. 기본 슬롯은 명시적 사용자 지정 서식을 우선하고 활성 평가 도구만 안내합니다. 규칙 기본값 생성은 `ruleDefaults.ts`로 분리했습니다.
  - 시간·중대성 추론의 부정 중단/호전 표현, 같은 월 부분 날짜 선후 미확정, 전언 기록 존재 시 시간 불확실 유지, 쌍별 문장 범위·라벨 약물 식별자 일치, 예정 G-CSF·발열 지속 시간 문맥, 비중대 행만 있는 SAE 비활성화와 의견 서식 보존을 적용했고, Step A는 활성 스팬 끝까지 전달하며 컴파일된 추출 범위와 본문 미추출 문헌 상태를 반영합니다. Rust Windows 테스트의 `cmd.exe` 호출에는 `/D`를 추가했습니다.

- 검증(CodeRabbit 리뷰 후속, Windows 11 Enterprise x64 · Node.js 22.23.5):
  - `node scripts/file-size-guard.mjs` 통과(430개 파일, `ruleCompiler.ts` 485줄·`ruleDefaults.ts` 신규 분리), `node scripts/check-docs.mjs` 통과, `VITEST_MAX_WORKERS=1 npm run verify -- frontend`(108개 파일 1,160건, 타입·린트·경계·파일 크기·빌드), `npm run verify -- rust`(Rust 175건 통과·기존 무시 6건, `causality_state_space` 5건 포함, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), `VITEST_MAX_WORKERS=1 npm run test:coverage`(108개 파일 1,160건, 문장 90.55%·분기 82.47%·함수 91.7%·줄 94.36%), `node --test scripts/quality-check.mjs`(40건), JetBrains MCP `lint_files` 오류 0건, `git diff --check`를 통과했습니다.

- 개선(A4 원문 보기 3D 뒤집기 · 간결한 검증 UI · KrLaw 원리 결정론 검증):
  - A4 앞면 위의 원문 풀 드로어를 제거하고, `rawEmr`이 있을 때만 상단 중앙 `[⇄ 원문 보기]` 버튼으로 세로축 3D 뒤집어 뒷면 `원문 · AI 반영 현황`을 엽니다. 빈 백지(`① 쓰기`)에서는 버튼을 숨기고, 뒷면은 원문 흐름 그대로 반영됨·확인 필요·제외됨을 자연어 사유와 검색·필터로 읽게 하며 항목별 편입/접기 버튼 대신 선택한 제외·확인 필요 항목에만 단일 보조 토글을 둡니다. 영문 내부 코드와 `[S....]` 표기를 UI에서 제거하고 표에는 인쇄에서 숨겨지는 작은 `원문` 링크만 남겼습니다.
  - `VerificationSummaryCard`는 확인 사항이 없으면 렌더링하지 않고 자연어 1~2줄 요약과 1단계 상세만 표시하며 `공식 기준(규칙 확정)`과 `임상 판단 필요(AI 추정)`을 구분합니다. Re-pull은 `원문에서 추가로 확인한 내용 N건`과 원문 이동 링크로 간결화하고, 클릭 시 A4 뒷면의 해당 위치로 뒤집혀 스크롤합니다. `rawEmr` 표기 변형(조사·영문 병기 등)이 있는 단문(≤8K) 패스트패스 리뷰에서도 긍정 문맥 원문 스팬을 표 행에 결정론적으로 보완해 `원문` 링크가 누락되지 않게 했고, 문서 전환 시 이전 문서의 스팬 점프 요청을 초기화하며, 뒤집힌 뒷면의 상단 바를 스크롤에 고정했습니다.
  - 인과성 시간 상태를 `effective_temporal_ok`/`effectiveTemporalOk` 기준으로 Rust·TS에서 통일하고 `causality_temporal.rs`의 도달 불가 분기를 제거했습니다. V5는 재투여 재발 미확인 Certain, Conditional 상태의 Possible 이상, Unassessable 불변식을 차단합니다. Rust 전수 테스트로 WHO-UMC 1,701·한국형 6,561·Naranjo 13,122 상태를 순회하고 대표 골든 벡터로 Rust↔TS 일치를 확인합니다.
  - 사용자 규칙 건전성 검사로 같은 목록 내부 모순, 상위 슬롯에 완전히 가려진 `shadowedRules`, 극단적 분량 제한과 5개 이상 필수 검토의견 구성의 이행 불가 조합을 탐지하고 설정 화면 `RulePriorityBox`에만 조용한 인라인 안내를 표시합니다. V6 팩트 증명 커널은 허가사항·첨부문서 언급과 선조회 문헌 quote의 대상 이상반응·약물 근거를 대조(`words_ok`)하고, 로컬 MedDRA 사전이 있을 때 LLT 코드의 `currency=Y`를 검증(`refs_ok`)합니다. Windows 하위 프로세스에는 `AGY_CLI_DISABLE_AUTO_UPDATE=true`를 설정해 Antigravity CLI 자동 업데이트 워커가 별도 콘솔 창을 띄우지 않게 했습니다.
- 검증(A4 원문 보기 · 검증 UI · KrLaw 결정론 검증, Windows 11 Enterprise x64 · Node.js 22.23.5):
  - `node scripts/file-size-guard.mjs` 통과(A4Workspace 1133→1128줄, reviewAiCall 575→559줄로 축소, 신규 CSS·테스트 분리), `node scripts/check-docs.mjs` 통과, `VITEST_MAX_WORKERS=1 npm run verify -- frontend`(105개 파일 1,137건, 타입·린트·경계·파일 크기·빌드), `npm run verify -- rust`(Rust 175건 통과·기존 무시 6건, `causality_state_space` 5건·Antigravity 자동 업데이트 차단 테스트 포함, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), `VITEST_MAX_WORKERS=1 npm run test:coverage`(105개 파일 1,137건, 문장 90.40%·분기 82.58%·함수 91.49%·줄 94.29%), `node --test scripts/quality-check.mjs`(40건), `git diff --check b0db40b..HEAD`를 통과했습니다. JetBrains MCP `lint_files`·`get_file_problems` 오류 0건(기존 스타일 경고만 존재)입니다.
- 수정(독립 코드 감사 후속 — PHI 세션 · EMR 인덱스 · 중립 리뷰 파이프라인 · 원문 복원 UI):
  - `CasePhiSession::mask_text`를 단일 패스 토큰 치환으로 고쳐 패스 간 등장 순서 역전과 신규 엔티티에서도 가명 토큰이 충돌하지 않게 했고, 케이스 PHI 세션을 LRU 20개 상한 `PhiSessionStore`로 분리했습니다. `preview_phi_mask_cmd`는 기존 세션 토큰을 읽기 전용으로 반영하며, 프론트는 케이스 전환·새 문서·홈 복귀 시 `clearPhiSessionSafe`로 이전 세션을 정리합니다.
  - EMR 태거의 불릿 부정·`이전` 시제·빈 MAR 토큰·`작성자` 서명 오탐을 Rust/TS에서 함께 수정하고, SQLite `emr_search`는 최신 `source_id`와 풀 필터를 SQL에 적용하며 Unicode 스니펫 경계를 클램핑합니다. `emr_spans.starts_doc` 마이그레이션과 UTF-16 오프셋으로 재로딩 후에도 PageIndex·오프셋을 보존하고, 식약처 매칭은 밀리그램/밀리리터 농도 표기를 복합제로 오분류하지 않습니다.
  - `RuleCompiler`를 거치지 않던 평가 기준 프롬프트 주입을 제거하고 Step C의 `opinionParts`/`toolMention` 모순, 첨삭 `WritingSettings.format`, 의견 스타일 미리보기, 규칙 우선순위 UI·평가 이력을 일관되게 연결했습니다. 분해 리뷰는 `prepareChatSession`으로 PHI 승인을 1회만 받아 모든 단계·폴백이 공유하고, Step B는 기존 인덱스 큐레이션을 보존하며 `fetchEvidence`·`evaluateRules`를 실제로 호출합니다. Step C JSON의 `causality.who`로 V5 비교 카드를 생성하고 V4~V6 치명 오류 시 1회 Targeted Repair를 실행합니다. 단문 리뷰도 V1~V6를 실행하며, 장문·단문 모두 우측 `교차검증 결과` 카드에 위반(V1 차단 행 포함)·비교 카드·What-If·질문·Re-pull 스팬을 표시합니다.
  - 혼합 다중 쌍에서도 검토의견 등급 불일치를 경고와 선택 적용(`평가표 등급으로 검토의견 동기화`)으로 노출하고 `Conditional (평가곤란)` 표기를 통일했습니다. A4 `① 쓰기`의 `rawEmr`는 AI 요약·정리본 적용 전까지 최신 입력을 추적하고 디바운스 인덱싱한 뒤 적용 시점부터 잠그며, 채팅 write·`.txt` 첨부·`adopt_emr_write`·보고서 분리 문서도 `rawEmr`와 인덱스를 연동합니다. 원문 풀 드로어는 `rawText` 변경 시 재인덱싱하고 표·채팅·리뷰 `[S....]` 스팬 칩에서 해당 스팬으로 열어 스크롤·하이라이트하며, Re-pull 스팬의 `[보고서에 편입]`은 SQLite·드로어 상태를 갱신합니다.
- 검증(감사 후속, Windows 11 Enterprise x64 · Node.js 22.23.5):
  - `node scripts/file-size-guard.mjs` 통과, `node scripts/check-docs.mjs` 통과, `VITEST_MAX_WORKERS=1 npm run verify -- frontend`(100개 파일 1,104건, 타입·린트·경계·품질 검사·파일 크기·빌드), `npm run verify -- rust`(Rust 169건 통과·기존 무시 2건, `llm_wait_validation` 4건 ignored, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), `VITEST_MAX_WORKERS=1 npm run test:coverage`(100개 파일 1,104건, 문장 89.92%·분기 81.58%·함수 91.36%·줄 93.93%), `node --test scripts/quality-check.mjs`(40건), `git diff --check b0db40b..HEAD`를 통과했습니다.
  - JetBrains MCP `lint_files`·`get_file_problems` 오류 0건, `analyze_calls`로 프로덕션 호출 연결을 확인했습니다(WebStorm 호출 계층은 Rust 심볼을 지원하지 않아 `clear_phi_session_cmd`는 검색·테스트로 확인). 실제 Windows 설치본 EXE/MSI 스모크와 실제 외부 AI·CLI 라이브 호출은 실행하지 않았습니다.
- 추가·수정(Phase 0A — 안정성 · 10× 기반 · 실사용 핫픽스):
  - Windows 네이티브 Claude·Gemini CLI도 표준 입력(stdin)으로 프롬프트를 전달해 32KB `argv` 제한을 피하고, Antigravity CLI(`agy`)는 `background_process`의 `CREATE_NO_WINDOW` 경로로 실행합니다. 로컬 Ollama `num_ctx`는 32,768에서 안전하게 상한을 두며, `--effort`를 지원하지 않는 Antigravity 모델에는 플래그를 보내지 않습니다.
  - 식약처 제품 매칭을 `mfds_match.rs`로 분리해 `&nbsp;` 등 HTML 엔티티를 디코딩하고 단일제·함량 일치 후보를 복합제보다 우선합니다.
  - 첨삭 기본 프롬프트의 본문 중복 전송을 제거하고, A4에 직접 붙여넣은 원문을 `rawEmr`로 자동 보존하며, `② 첨삭 > 정리본 적용` 버튼 반응성을 보강하고 `clarification` 문장 비교를 `O(N)` 집합 비교로 경량화했습니다. A4 `AI 작성` 완료가 이전 채팅 실패 배지를 물려받지 않도록 작업 출처를 구분했습니다.
- 추가·수정(Phase 0B — Tier 3 중립 거버넌스 `RuleCompiler`):
  - `src/types/governance.ts`, `src/domain/governance/ruleCompiler.ts`·`ruleConflicts.ts`를 신설해 `Tier 1 안전 > Tier 1 가이드라인 > caseRules > EvaluationProfile > WritingSettings > customRules > Fallback` 우선순위, 7축 충돌 탐지, 슬롯 컴파일(사용자 지정 슬롯의 앱 기본 문구 미방출), `profile.criteria` 등급 고정 안전 필터를 구현했습니다.
  - `reportConfig.evalTools`·`opinionParts` 6종을 AI 리뷰 프롬프트에 반영하고, `WritingSettings`를 A4 AI 작성·채팅 쓰기·첨삭 프롬프트에 일관 적용했습니다. 코어의 `줄글`·`도구 약어 생략`·CTCAE 강제 문구는 폴백 슬롯으로 내렸습니다.
- 추가·수정(Phase 0C — Tier 1 공식 가이드라인 · Exoskeleton 검증 · V2~V4):
  - `evalChecklist.ts`를 `temporalFacts.ts`·`severityInference.ts`·`evalContext.ts`로 분리하고 `c1` 데모 분기를 시드 데이터(`seedWhoChecks.ts`)로 옮겼습니다. `unknownOnsetOutcome` 억지 결합을 제거해 시간 선후관계와 회복 결과를 분리하고, `missing_supplementable`/`missing_window_only`의 `Conditional (평가곤란)`을 복원했습니다.
  - 시간 정보가 없어도 한국형·Naranjo 공식 0점 합산 점수와 등급을 보존하며 `temporalState`·`dataSufficiency`를 분리 표시하고, 수동 잠금(`locked: true`) 문항을 최우선으로 존중합니다. `strict`의 `delayed_after_stop` 일괄 감점과 `first_dose_irr` 편향을 제거하고 Rust `causality_temporal.rs`와 TS `causalityRules.ts`·`assessAiCausalityUpgrade` 기준을 통일했습니다.
  - 리뷰 프롬프트의 사전 `"이 값과 반대로 서술하지 말 것"` 앵커링을 제거하고 `crossVerify.ts`의 V1~V6(동일 스팬 수치 대조, 다중 쌍·병용약 시간 역전, 표↔의견 정합성, Tier 1 위반 차단과 비교 카드·What-If 민감도, 인용 감사)를 구현했습니다. `reconcileOpinionCausality`는 다중 쌍 문장 매핑 불일치를 경고·선택 적용으로 전환하고, `dateGaps.ts`는 모든 의심약·병용약 × 이상반응 시간 역전을 검사합니다.
- 추가·수정(Phase 1 — 비파괴 원문 DB · ConText/MAR 태깅 · 복구 UI · V1):
  - SQLite에 `emr_sources`·`emr_spans`·`emr_span_annotations`·`emr_spans_fts`(trigram)·`emr_curation_state`를 추가하고(`storage/emr_store.rs`·`emr_search.rs`), `AdrCase.emrSourceId`·`emrStats`와 체크포인트 `rawEmr` 경량 스냅샷을 연동했습니다.
  - Rust `clinical/emr_index`와 TS 폴백이 `concat(spans) === raw_text` 무손실 분절, PageIndex 목차 트리, ConText/NegEx/MAR/시제 태깅을 수행하고 타과 신규약·알레르기력·이상 검사/활력징후·SAE 단서·MAR 상충을 자동 `Flagged`로 보존합니다. `원문 풀` 드로어(`EmrSourceDrawer.tsx`)와 `SpanEvidenceChip.tsx`를 추가해 FTS5 검색·필터·1클릭 편입/접기·원문 오프셋 점프를 제공합니다.
  - `emrExtract.ts`가 `Assessment(A])` 섹션과 비날짜 Plan 줄을 보존하고, 반복 정상 혈압만 접으며 이상 혈압·접두사가 같은 다른 과거 소견을 보존하고, 검사희망일·예약일 등 미래 예정 오더를 제외합니다.
- 추가·수정(Phase 2 — 10× 초장문 다중 패스 · 추론/표현 분해 · Re-pull):
  - `CasePhiSession`(`clinical/phi_session.rs`)을 `AppState`에 연결해 케이스 단위 메모리 전용 가명 토큰을 다중 패스·채팅 간 유지하고, 모든 AI 요청(`caseId`)이 세션 키를 전달하도록 연결했습니다. `longEmrPipeline.ts`·`promptStages.ts`·`targetedRepair.ts`로 12K 초과 EMR의 청크 Map → Step A → V1~V3/1회 Targeted Repair → Step B → Step C → V4~V6 분해 파이프라인과 8K 이하 패스트패스를 구현했으며, `reviewAiCall.ts`가 실제 리뷰 경로에서 8K 초과 원문을 분해 파이프라인으로 라우팅하고 실패 시 기존 경로로 폴백합니다.
  - `emrRepull.ts`가 채팅·리뷰에서 FTS5/PageIndex로 접힌 원문 스팬을 동적으로 재조회하고 출처 스팬과 1클릭 편입을 제공하며, 100K+ 합성 다중 문서 EMR 회귀 테스트(`neutralGuidelineLongEmr.test.ts`, `phase1Phase2Integrations.test.ts`)를 추가했습니다.
- 검증: Windows 11 Enterprise x64, Node.js 22.23.5에서 `VITEST_MAX_WORKERS=1 npm run verify -- frontend`(94개 파일 1,071건, 타입·린트·경계·파일 크기 가드레일·빌드), `npm run verify -- rust`(160건 통과, 기존 무시 6건, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), `VITEST_MAX_WORKERS=1 npm run test:coverage`(문장 88.61%·분기 80.14%·함수 89.67%·줄 92.53%), `node --test scripts/quality-check.mjs`(40건), `node scripts/check-docs.mjs`를 통과했습니다. 초기 구현 중 JetBrains MCP 서버는 연결 실패(ECONNREFUSED)로 정적 검증 스크립트를 사용했고, 이후 WebStorm MCP 연결 후 `lint_files`·`get_file_problems`·`analyze_calls`로 변경 파일과 리뷰 경로를 재검토해 누락된 프로덕션 연결을 보완했습니다. 실제 Windows 설치본 EXE/MSI 업그레이드와 실제 외부 AI 키 라이브 호출은 이번 변경에서 실행하지 않았습니다.

## [0.1.31] - 2026-12-15

- 릴리스: `0.1.31`로 앱/인스톨러 버전을 올리고 PR #125(`0.1.30` 실사용 UX·MedDRA 표기·KAERS 8탭·복합 규칙 스코프 개선 및 CodeRabbit 후속 보완)를 반영한 `personal-v0.1.31` Windows 배포를 준비했습니다.
- 수정(실사용 UX · MedDRA 표기 · KAERS 복사 · 복합 규칙):
  - 빈 A4 문서에서 `"아래 EMR 내용으로 첨삭해줘."`처럼 복합 명사·조사(`으로`/`로`)가 붙은 앞줄 요청 문구도 EMR 초안 채택 시 제거하고, 선택 카드 제시나 동시 편집 보호 시점에 `AI 첨삭 완료` 배지가 미리 뜨지 않도록 수정했습니다.
  - `formatMeddraKoCode`가 이미 `"용어 (8자리 코드)"` 형식인 값을 `발진(발진 (10037844))`처럼 이중 괄호로 감싸지 않도록 정비하고, 이상반응 표에서 이상반응명을 다른 용어로 고치면 이전 `meddra` 코드가 함께 비워져 잘못된 코드가 남지 않게 했습니다.
  - `KAERS 8탭 작성 · 복사용 도우미`에서 표준 MedDRA 표기, 비어 있는 환자 메타 항목 제외, CTCAE 및 쌍별 인과성 요약 포함을 반영했습니다.
  - `③ 리뷰` 단계에서도 복합 규칙 명령의 남은 순수 초안 요청(`"... 쓰고 초안 만들어줘"`)은 `write` 스코프로 실행해 `리뷰 전 확인` 모달에 가로막히지 않도록 개선하고(`검토`가 포함된 복합 요청은 `review` 유지), `KAERS 8탭` 복사 시 현재 행에 없는 무효화된 쌍별 평가 제외 및 `AI 추정·근거 확인 필요`/`gradeConflict` 안내를 반영했습니다.
  - 검증: Windows 11 x64, Node.js 22.23.5에서 `npm run verify -- frontend`(92개 파일 1,047건, 타입·린트·경계·파일 크기 검사·빌드), `npm run verify -- rust`(144건 통과, 무시 6건, Clippy `-D warnings`), `npm run verify -- ui`(Playwright 21건), JetBrains WebStorm(`inspect.bat`, 변경 파일 경고 0건), `node scripts/check-docs.mjs`, `git diff --check`를 통과했습니다.

## [0.1.30] - 2026-12-15

- 릴리스: `0.1.30`으로 앱/인스톨러 버전을 올리고 PR #123(인과성 · 부분 날짜 · 작업 로그 · 다중 턴 채팅 개선 및 CodeRabbit/WebStorm 리뷰 후속 보완)을 반영한 `personal-v0.1.30` Windows 배포를 준비했습니다.
- 수정·개선(인과성 · 부분 날짜 · 작업 로그 · 다중 턴 채팅):
  - 펼친 작업 로그 드로어(`.live-review-flow__drawer`)만 불투명 흰색(`#ffffff`)으로 바꾸고 접힌 상태 캡슐은 투명 글래스를 유지하며, 강제 색상(`forced-colors`) 대응을 보존했습니다.
  - 검토의견 인과성 동기화가 WHO-UMC 등급의 한국어 괄호를 함께 고치고, 쌍별 등급이 서로 다른 다중 쌍 보고서에서는 등급 문장을 덮어쓰지 않습니다. `평가불가` 쌍과 점수 쌍이 섞여도 한국형·Naranjo 문장을 덮어쓰지 않으며, 시간적 선후관계가 없고 중단 후 호전만 확인된 경우 TS·Rust 모두 WHO-UMC·한국형·Naranjo를 평가 불가로 맞춥니다. 평가 불가(`Unassessable`) 쌍에서도 AI 상향 등급은 규칙 등급을 유지한 채 `gradeConflict`로 표시하고, 쌍 정규화 키를 통일했습니다. TS 로컬 폴백의 SAE 표기(`중대성(SAE) 검토`)와 EMR 라벨 문구(`emrBox`)를 Rust `causality.rs`와 일치시켰습니다.
  - A4 날짜 입력에서 `6월`·`2025년 6월`·`2025년 6월 초/중순/말` 같은 한글 부분 날짜를 보존하고 `2월 31일`처럼 달력에 없는 날짜는 거부합니다. `adrUpdate`와 `dateGaps`의 중복 연도 경고를 제거하고, 타임라인 정렬은 연도 없는 날짜를 억지로 끼워 넣지 않고 안전하게 처리합니다.
  - 설정에서 직접 추가한 모델명을 `customModels`로 보존해 서버 감지 목록에 없어도 선택 목록에 남기고, 서버에서 사라진 stale 모델만 저장돼 표시 목록이 라이브 모델로 폴백된 상태에서도 라이브 모델 체크 해제가 정상 저장되도록 수정했습니다. `CodexCli` 첨삭은 `codex mcp list` 서브프로세스 없이 `config.toml`에서 BOM·점 포함 이름·인라인 TOML까지 읽어 MCP를 비활성화합니다. 빈 A4에 채팅 EMR을 반영하는 선택지는 동시 편집을 감지하면 덮어쓰지 않고 대화에 내용을 남기며, 확인 질문의 `직접 입력`은 선택지·저장 답변·적용 배지에서 제외하고 직접 입력 선택지 유무만 다른 중복 `attribution` 질문은 하나로 합칩니다. 플로팅 독 확인 질문에도 이미 반영된 답변의 `반영됨` 배지를 표시합니다.
  - 채팅·첨삭·리뷰 프롬프트와 읽기 전용 질문에 저장된 확정 평가 요약(`who`·`kor`·`naranjo`·`ctcae`·`pairEvals`·핵심 `doubts` 최대 3건)을 경량으로 추가하고, 첨삭·리뷰 요청에 최근 제한 대화 이력을 전달합니다. 이전 대화 이력이 있는 스레드에서는 30자 이하 후속 발화를 순수 인사·잡담이 아닌 한 `casual`로 떨어뜨리지 않게 하고, `챗봇에 질문`은 읽기 전용 `질문` 모드로 전환합니다. 영단어 약물 오추출, 빈칸 이동 버튼의 0 기반 행 번호, MedDRA 과도 가로채기와 복합 규칙 명령을 수정했으며, 일반 약리 질문에는 현재 문서 맥락을 주입하지 않습니다.
  - `LlmChatRequest`에 `messages[]`를 추가해 클라우드 자동 마스킹이 켜져 있을 때(기본값) 모든 대화 턴에 PHI 마스킹을 적용하고, OpenAI 호환·Anthropic·Gemini·Ollama는 네이티브 다중 턴 메시지로, 구독 CLI는 경계에서 하나의 프롬프트로 직렬화해 전달합니다. 프런트엔드는 최근 턴 슬라이딩 윈도우와 결정론적 요약을 사용합니다.
  - 채팅 입력창의 수동 `로컬 조회` 칩 행을 제거하고 `AI에 전달할 맥락: …` 1줄 요약만 남겼습니다. `발현일이 투여 종료 후인데 인과성 확인해줘`처럼 임상 질문·분석 의도가 섞이면 `resolveLocalChatAction` 정적 단답으로 가로채지 않고 로컬 빈칸·날짜·MedDRA 조회 결과를 문맥으로 자동 첨부(passive RAG)하며, 순수 단답 로컬 조회 요청만 즉시 응답합니다. `이번 보고서만 간결하게 쓰고 초안 만들어줘`처럼 규칙 저장과 작성·첨삭·질문이 함께 들어오면 규칙 저장 뒤 남은 요청을 이어서 실행합니다. AI 응답의 모든 8자리 MedDRA 코드를 로컬 SQLite에서 사후 검증하고, MedDRA와 문헌을 함께 묻는 질문은 로컬 조회와 공식 문헌 근거를 함께 사용합니다.
  - 검증: Windows 11 x64, Node.js 22.23.5에서 `npm run verify -- frontend`(91개 파일 1042건, 타입·린트·경계·파일 크기 검사·빌드), `npm run verify -- rust`(144건 통과, 무시 6건, Clippy `-D warnings`), `npx playwright test --workers=1`(21건), `node --test scripts/quality-check.mjs`(48건), `node scripts/check-docs.mjs`, `git diff --check`를 통과했습니다. 실제 설치된 WebView2·실제 AI/CLI 호출 화면은 이번 변경에서 직접 확인하지 않았습니다.

- 수정(인과성 일치 · 부분 날짜 · 빈 A4 첨삭 · 확인 질문):
  - 빈 A4 문서에서 `첨삭까지` 모드로 EMR 원문을 채팅에 입력하면 즉시 실패하지 않고 채팅 내용을 A4 초안으로 반영해 첨삭하거나 초안 작성으로 전환할 수 있는 선택 카드를 제시합니다.
  - TS·Rust 양쪽에서 의심약·투여 시작일·중단 후 경과 등 핵심 사실이 모두 부족하면 수치 `0점` 대신 `평가불가 (정보 부족)`/`Unassessable`을 우선 표시하고, 리뷰 프롬프트·쌍별 평가·검토의견이 동일한 인과성 평가 기준을 공유하도록 일치시켰습니다.
  - `"6월"`처럼 연도가 없는 부분 날짜는 형식 오류(`date-invalid`) 대신 `연도 확인 필요`로 구분하고, 연도·일자를 임의로 추정하지 않은 채 확인 질문으로 보존합니다.
  - 확인 질문 카드에 `반영됨` 배지와 `완료`·`보류`·`재확인`·`미확인` 상태 구분을 추가하고, 동일 의미 `attribution` 질문 중복 생성과 보류(`deferred`) 질문 재질문을 억제했습니다.
  - 첨삭·리뷰 단계에 통합 적용 요약과 복원 지점을 정리하고, 리뷰 분석 패널에서는 `인과성 · 중증도 판정` 카드를 최상단에 두고 `이력 · 복원 · 규칙`은 하단 기본 접힘 영역으로 정리해 좁은 패널 가로 잘림을 해소했습니다.
- 수정(모델 동기화 · 대기·취소 안내 · MedDRA 대화 맥락):
  - 설정의 표시 모델 목록과 채팅 모델 선택기에서 서버에 없는 모델을 구분·제한하고, 404 model not found 시 모델 갱신·선택 변경 안내를 덧붙였습니다. 사용자가 직접 추가한 모델명은 서버 감지 목록에 없어도 보존합니다.
  - 30초 이상 긴 실행 시 단계별 대기 원인을 구체적으로 표시하고, 외부 경로 취소 시에도 완료가 아닌 취소 상태로 일관되게 표시합니다.
  - `"비슷한거는 없어?"` 같은 후속 질의가 로컬 MedDRA 용어 검색으로 오인되지 않도록 경계를 정리하고, 어근 기반 유사 후보 제안과 직전 미일치 검색어의 LLM 문맥 전달을 추가했습니다.
- 수정(Windows 무콘솔 실행 · 오프닝 부드러움):
  - 모든 `CodexCli` 채팅 실행과 모델 목록 조회에 `--ephemeral`, `--disable apps/plugins/code_mode_host`, 그리고 `config.toml`에 등록된 MCP 서버 비활성화 인자를 적용했습니다.
  - 렌더링 차단 CDN 스타일 링크를 제거하고 작업 공간 로딩(`workspaceLoaded`) 완료 후 창 표시·`PrismIntro` 재생을 시작해 초기 흰·연보라 깜빡임과 중간 끊김을 없앴으며, `N=280`·`quadraticCurveTo` 2차 베지어 보간·10단계 텍스처로 곡선 품질을 다듬었습니다.


- 추가(채팅 맥락 · 규칙 투명성):
  - A4 선택 범위, 직전 AI 수정과 되돌리기 가능 여부, 대화에서 언급한 약물·조건, 현재 문서·표 상태를 `ChatStructuredContext`로 조립해 질문·첨삭·리뷰 요청에 전달합니다. 후속 지시는 개별 문장 목록이 아니라 선택 범위·직전 변경·대화 엔티티·편집 권한을 조합한 상태 계획으로 해석합니다.
  - `임상 사실 보존 > 안전성/규칙 엔진 > 문서별 규칙 > 공통 스타일 규칙` 우선순위를 프롬프트와 리뷰 화면에 공통 적용하고, 충돌 규칙과 사용자가 해제했거나 안전 기준 때문에 제외한 규칙을 사유와 함께 표시합니다. 같은 규칙 계획이 모델 선택과 무관하게 전달됩니다.
  - 본문·EMR·채팅 첨부·구조화 맥락의 앱 자체 길이 상한을 두지 않습니다. 실제 수용 범위는 선택한 공급자·모델의 컨텍스트 한도에 따르며, 공급자 오류는 사용자에게 표시합니다. 대화·검토 흐름·근거·평가 이력·문서 복원 지점도 앱 자체 개수 상한 없이 유지하고 긴 문헌 성분·PubMed·OpenFDA 결과를 임의로 잘라내지 않습니다.
- 추가(복원 지점 · 평가 이력):
  - AI 본문 정리·표·문장 일괄 적용·작성 초안 적용 전에 자동 복원 지점을 문서에 저장하고 오른쪽 리뷰 패널에서 한 번에 되돌릴 수 있습니다. 앱 자체 개수 상한 없이 문서에 보존합니다.
  - 재평가 시 직전 쌍별 등급·중대성·CTCAE·검토의견과 사용 모델·규칙 스냅샷을 앱 자체 개수 상한 없이 저장하고, `평가 이력 비교` 카드에서 현재 결과와 나란히 비교합니다.
- 검증(A4 0.1.28):
  - 합성 데이터 Playwright 시나리오로 여러 줄 입력·드래그 선택, 선택 맥락 전달, 메모 연결, 긴 영문·날짜 줄바꿈, 70~80% 배율, 저장 후 재열기를 확인했습니다. 자동화한 11개 점검 중 실제 코드 수정이 필요하다고 재현된 항목과 브라우저 기준에서 정상임을 확인한 항목을 구분해 PR 기록에 남깁니다.

- 수정(Phase 4 리뷰 후속 · 채팅·복원 안전성):
  - 채팅 카드 적용 기록에 문서·대화 식별자를 붙여 다른 문서·새 대화의 프롬프트와 저장된 맥락 기록에 섞이지 않게 했습니다. 변경 요약은 적용한 필드의 길이·개수 같은 구조 정보만 담고, 의견 필드의 앞부분 60자 발췌가 포함되며 `rawEmr`·복원 지점 목록·평가 이력은 직렬화하지 않습니다.
  - 복원 지점 스냅샷에서 이전 `checkpoints`를 제외해 자동 저장 JSON이 문서 크기에 선형으로 비례하도록 했습니다. 40개 복원 지점의 저장·재열기·복원과 일반 undo/redo를 회귀 테스트로 확인했고, 리뷰 완료와 채팅 카드 적용 뒤에도 새 복원 지점을 유지합니다.
  - 리뷰는 요청 시점의 평가 기준·적용 규칙·정책을 평가 이력에 기록하고, 규칙 전용·오프라인 평가는 `rules/local`로 기록합니다. `rawEmr`만 바뀐 경우와 최종 updater 직전 변경 모두 이전 리뷰 결과를 반영하지 않습니다.

  - 규칙 계획에서 상위 규칙과 충돌하거나 사용자가 해제했거나 안전 필터가 제외한 규칙을 활성 지시와 모델 전송 규칙 블록에서 모두 제거하고, 읽기 전용 보고서 요청에도 같은 규칙 계획을 전달합니다. 화면의 미적용 목록은 사유 확인용으로만 따로 유지합니다. 공통·프로필 표현·이번 문서 규칙에 공통 안전 필터를 적용하고 평가 기준(criteria)은 판정 기준이므로 예외로 둡니다.
  - OpenFDA 성분·상품명 조회에 `limit=3`을 적용해 파서 대상 문단이 뒤쪽 라벨에만 있어도 유효 후보를 잃지 않게 했고, 구독 CLI는 긴 프롬프트를 Codex CLI의 전 OS와 비-Windows Claude·Gemini CLI에서 표준 입력으로 전달하고, Windows 네이티브 Claude·Gemini 실행 파일은 argv 방식과 OS 인수 길이 제한을 유지합니다.
  - `채팅에 추가` 뒤에도 선택 범위를 같은 대화의 전송까지 유지합니다. 문서 전환, 다른 대화, 전송·메시지 편집 뒤에는 이전 선택 범위를 재사용하지 않고, 선택 원본 구역이 확인되지 않으면 전송하지 않습니다. 채팅 맥락 상세는 긴 내용에 내부 스크롤을 둡니다.
- 성능(오프닝 · 초기 로딩):
  - 프리즘 오프닝(`PrismIntro`)의 리본 6-스톱 단면과 별빛 글로우(`shine`)를 마운트 시 오프스크린 캔버스 텍스처·스프라이트로 1회 프리렌더링(`prismIntroRenderer`)하고, `tintCached` 색상 캐시·경로/스파크 경량화·GPU 합성 배경 페이드(`.prism-backdrop`)·`offsetWidth`/`offsetHeight` 리사이즈 시점 캐싱으로 프레임당 그라디언트 생성 및 강제 리플로우를 제거했습니다. 캔버스 backing store는 CSS 너비의 1.25배와 1440px 중 작은 값으로 제한했습니다. 재생 배속(`PRISM_INTRO_TIME_SCALE = 1.42`)과 전용 `maxDtSeconds = 0.1` 옵션으로 기존 비주얼 스타일을 유지하면서 오프닝 길이를 약 1.94초로 단축했습니다.
  - 앱 시작 시 호출되는 7개 스토리지 조회 커맨드(`load_cases_cmd`, `get_meddra_status_cmd`, `read_style_rules_cmd`, `read_dictionary_cmd`, `read_path_b_cmd`, `read_wiki_refs_cmd`, `read_settings_cmd`)를 `async fn` + `spawn_blocking`으로 옮겨 Windows WebView2 메인 UI 스레드 블로킹을 제거했습니다. 또한 작업공간별 초기화 직렬화 잠금·원자적 기본 파일 생성·동일 경로 DB 스키마 재확인 및 파일 전용 리더(`read_*_at`)를 적용하고, 초기 문서 목록 조회 실패 시 `다시 불러오기` 재시도 안내를 추가했습니다.
  - 사전(`dictionary.json`)·참고자료(`refs.json`)·PathB 사례(`path_b.json`)·작성 규칙(`style_rules.md`)은 각각의 첫 읽기 성공 여부를 따로 관리합니다. 초기 읽기 중 편집은 메모리와 대기 목록에 보존하며, 읽기 실패 상태에서는 기존 파일을 빈 목록이나 새 항목만으로 덮어쓰지 않습니다. 같은 소스의 읽기 성공 뒤 디스크 항목과 사용자 편집을 병합해 한 번 저장하고, 재시도 성공 시 `다시 불러오기` 안내를 제거합니다.

- UI/UX(무채색 리퀴드 글래스 · 작업 상세 로그):
  - AI 도우미 상태 도크(`.chat-mascot-dock`)와 A4 상단 진행 배너(`.a4-work-status`)의 색조(남색·보라색 그라데이션, 초록 점, 무지개 점)를 제거하고 무채색 투명 리퀴드 글래스로 통일했습니다.
  - 기본 도크 카드는 스크롤 목록과 `"작업을 완료했습니다."` 문구 없이 최신 활동만 2줄로 간결하게 표시하고, 카드를 클릭하면 위쪽으로 무채색 리퀴드 글래스 상세 작업 로그가 열려 검색 출처, 발견한 공개 근거 링크(클릭 이동), MedDRA 매핑·인용 감사·추론 단계를 확인할 수 있습니다.
  - 작업 완료 기록을 작업 ID·대화 범위·시작/완료 시각·상태와 함께 저장하고, 대화를 떠났다 돌아오면 원래 작업의 제목·시각·상태와 상세 로그를 복원합니다. 진행 줄이 없는 완료도 빈 기록으로 남겨 같은 문서의 다른 대화에 있던 근거 링크가 새 완료 요약으로 재사용되지 않습니다. 취소·실패 자동 펼침, 직접 닫은 로그의 재열림 방지, Esc 닫기, 첨삭 진행 전달은 유지합니다.

- 개선(MedDRA 채팅 조회 · 후속 대화 · 다중 후보):
  - 로컬 MedDRA 채팅 조회 결과를 LLT 기준 `한글 (코드번호) | 영문` 형식으로 표시하고, 같은 PT 계열·동의어 등 다른 후보도 함께 추천합니다.
  - `Past History`·`과거력`·`기타` 같은 EMR 구역 제목을 검색어에서 걸러내고, `당뇨` 입력 시 임상적 `당뇨병 (10012601) | Diabetes mellitus`를 우선 추천하면서 `당뇨 (10018473) | Glycosuria`도 다른 후보로 표시합니다.
  - 직전 MedDRA 조회를 이어받는 단독 용어(`가려움증`), 지시어 동반 질문(`가려움 (10023084) 이거는?`), 8자리 코드 DB 등재 확인(`우리 자료에 10023084 있지 않아?`), 단순 재확인(`확인해봐`)을 일반 AI 채팅으로 흘리지 않고 로컬 SQLite DB에서 직접 검증합니다.
  - 코드 비교·계층 질문 시 최근 대화의 코드까지 로컬 DB에서 재조회해 상위 PT 정보와 함께 프롬프트에 주입하고, `ChatMarkdown`이 `다른 후보` 하위 불릿 뒤에도 번호 목록 순서를 유지하도록 보완했습니다.
  - 직전 MedDRA 조회 뒤 여러 메시지가 지난 상태에서 `차이`·`확인` 같은 일반 단어나 사용자 인용문만으로 과거 조회를 상속하지 않도록 현재 질문의 MedDRA 참조를 먼저 판별합니다. `왜 문헌 검색이 안 돼?` 같은 문헌 질문은 문헌 조회와 의학 출처 안내 경로를 유지하고, 명시적으로 MedDRA를 가리키는 질문만 기존 조회 결과를 설명합니다. 사용자 메시지에 인용된 결과 문구는 실제 조회 기록으로 추정하지 않습니다.
  - `10023084랑 10037087 조회해줘`처럼 한 문장에 나열된 여러 8자리 코드를 각각 독립 검증하고, 서로 다른 PT에 속한 코드와 한 코드만 미등재인 경우도 구분해 표시합니다. 명시적 코드는 AI 용어 해석 호출로 보내지 않습니다.


## [0.1.29] - 2026-12-15

- 릴리스:
  - #117과 #119를 포함한 최종 `main` 변경을 Windows 개인용 업데이트 `0.1.29`로 패키징합니다.
  - 동일한 EXE·MSI 설치 파일로 신규 설치와 `0.1.28` 업그레이드를 확인한 뒤 `personal-v0.1.29` 릴리스에 게시합니다.


## [0.1.28] - 2026-12-13

- 수정(Windows 콘솔 팝업 · 오프닝 부드러움):
  - Windows 백그라운드 CLI 명령 생성(`background_process::command`)에 기본 `Stdio::null()`·파이프 핸들을 지정하고, `codex app-server` 모델 조회 시 `--disable plugins --disable apps`를 전달해 불필요한 MCP 래퍼 실행을 차단했습니다. 또한 `managed_codex`가 오래된 `.download-*` 임시 폴더를 정리하며, 초기 구동 및 런타임 갱신 프로브 시 저장·캐시된 `antigravityCli` 모델 목록을 우선 사용해 매 실행 불필요한 `agy.exe models` 호출을 줄였습니다.
  - `index.html` 배경과 첫 프레임의 `showPrismIntro` 초기 상태를 `#faf9f7` 오프닝 레이어로 동기화해 앱 실행 직후 홈 화면이 잠깐 비친 뒤 오프닝으로 덮이던 깜빡임을 제거했습니다.
  - `PrismIntro`의 350ms 폰트 대기 지연을 없애고, 첫 실행 시 백그라운드 프로브·업데이트 확인을 오프닝 종료 후로 미루며, 캔버스 경로 분할·스파크 수·레티나 해상도 캡과 `dt` 보정으로 오프닝 재생을 부드럽게 개선했습니다.
  - Windows 콘솔 팝업 회귀를 자동으로 차단하기 위해 `scripts/quality.mjs`(`checkRustWindowsConsole`)와 `background_process` 테스트에 `windows_subsystem = "windows"`, `CREATE_NO_WINDOW`, `Stdio::inherit` 금지 등 정적 가드레일을 추가하고, Windows 설치 앱 스모크 테스트(`.github/adr-windows-smoke.mjs` · `.github/windows-console-watcher.mjs`)에서 `ConsoleWindowClass`·`CASCADIA_HOSTING_WINDOW_CLASS`·`VirtualConsoleClass` 창이 한 번이라도 나타나면 실패하도록 검증을 추가했습니다.

## [0.1.27] - 2026-12-13

- UI/UX:
  - 프리즘 오프닝(`PrismIntro`)을 최초 실행 1회가 아니라 동작 줄이기가 꺼진 상태에서 앱을 켤 때마다 재생하도록 변경하고 별도 다시보기 설정은 두지 않았습니다.
  - 홈 문서 목록에서 `이 문서 열기 →` 버튼을 제거해 왼쪽 라일락 폴더 또는 오른쪽 목록 카드 클릭만으로 문서를 열 수 있게 하고, 목록 항목 호버 시 카드가 살짝 튀어오르며 왼쪽 폴더 겉면과 안쪽 종이 내용물이 서로 다른 탄성·위상으로 흔들리며 튀어오르는 애니메이션을 추가했습니다.
  - 오른쪽 분석 패널의 확인 질문 접힘/보류 카드와 첨삭 제안 버튼을 보라색 대신 연노란색으로 바꾸고, 줄바꿈 시 가운데로 모이던 확인 질문 요약 버튼을 왼쪽 정렬했습니다. 첨삭 제안 버튼의 `(적용)` 접미사를 제거하고 `"원문" 의학사전 추가`로 등록 대상 단어를 명시했으며, `원문`과 적용 후 `적용됨` 결과를 토큰 차이(`diffFixText`)와 함께 표시해 변경된 단어·구절과 적용 여부를 한눈에 구분할 수 있습니다.
  - A4 본문 첨삭 화면에서 교정 강조(`.hl-issue`)를 `inline-block` 대신 문단 흐름을 유지하는 `inline`으로 바꾸고, 강조된 원문 단어 또는 위 제안 문구 클릭 시 즉시 적용되면서 다른 교정 표시와 본문 서식이 유지되도록 수정했습니다(직접 편집은 본문 더블클릭 또는 `본문 수정` 버튼 사용).
  - AI 도우미 입력창에서 작업 중일 때 별도의 중단 버튼을 추가로 띄우지 않고, 기존 보내기(`↑`) 버튼 자체가 제자리에서 작업 중단(`■`) 버튼으로 전환되도록 정리했습니다.
  - AI 도우미의 실시간 진행 흐름 도크(`.chat-mascot-dock`)를 마스코트 캐릭터 높이 수준으로 작게 제한하고 짙은 불투명 글래스로 마감했으며, A4 상단의 모델·추론 상태 배너(`.a4-work-status`)에도 반투명 글래스 스타일과 다이내믹 아일랜드 스타일의 탄성 펼침·접힘 모핑 애니메이션을 적용했습니다.
  - 분석 패널의 KAERS 감사 항목 이동 버튼을 `항목 이동` 텍스트 대신 간결한 위치 핀 아이콘 버튼으로 바꾸고, 호버·초점·클릭 시 해당 A4 입력칸까지 한 번만 꺾이는 직선 점선 연결선(`.kaers-jump-connector`)으로 위치를 표시합니다.

## [0.1.26] - 2026-12-13

- 수정(채팅·쓰기 안전성):
  - `useChatSendWorkflow`에서 AI 쓰기 응답(본문 1회 재요청 포함) 반영 직전 및 `updateCaseById` updater 내부에서 요청 시점 기준값과 현재 문서의 `title`·`detail`을 비교(`applyChatReportWithConflictGuard`)해, 요청 중 사용자가 직접 수정한 필드는 덮어쓰지 않고 보존합니다. `getCaseById` 확인 이후 updater 실행 전 사용자 편집이 끼어들어도 React updater 내부 부수효과 없이 커밋 후 최종 결과(`reconcileCommittedChatWrite`·`formatChatWriteOutcome`)를 대조해 `writingNotes` 유지와 토스트·채팅 안내를 일치시킵니다.
  - 읽기 전용 질문·일반 의학 질문·로컬 MedDRA 조회 중 다른 문서로 이동해도 늦게 도착한 응답은 원래 대화(`threadId`)에 저장하며(삭제된 대화 복구 금지, 20건 보관 한도에서 밀려난 대화의 후속 메시지·부모 계보 보존, `■ 중단`, 이전 메시지 편집 재요청 취소, 임상 쓰기·첨삭·리뷰의 늦은 문서 반영 차단 유지), 현재 열린 문서와 대화는 바꾸지 않습니다.
  - `usePhiGate` 전송 전 확인 거절 시 명시적 `phiCancelled`를 전달하도록 보완해 빈 본문 1회 재요청(`본문 반영 재요청`)에서 두 번째 PHI 전송 확인을 거절하면 본문 누락 오류 대신 외부 AI 전송 취소를 안내하고 문서를 변경하거나 추가 재시도하지 않습니다.
  - CodeRabbit 리뷰 및 후속 재검토 보완: `A4OpinionStyleEditor`·`useOpinionStyleRules`의 보고서 전환/드로어 세대/사용자 규칙 입력/미리보기 이후 변경된 검토의견·거부 후 최신 의견 재시도 가드, `ReferenceMeddraPanel` 파일 로딩 중 제목 보존, 설정 모달 종료 후에도 `useAppSettings.toggleEnabledProvider` 키 동기화·API 키/ChatGPT 오류 알림·MedDRA 전역 건수 갱신과 탭 전환 간 MCP 등록 결과 유지, `useCaseWorkspace`의 충돌로 건너뛴 AI 쓰기 시 기존 `undo`/`redo` 기록 보존, `formatChatWriteOutcome`의 충돌 모델 원문 인용 구분, `useEvaluationSettingsState` 긴 글 초기화 통합, `useMascotWorkState` 동기 ref 관리, `domain/timeline` 종료 시각 중복 탐색 제거, `useProofreadingWorkflow` 빈 본문 조기 반환 순번 보호 및 변경 시 미등록 카드 차단, `useReviewWorkflow` 오래된 사전 문헌 키 격리 및 무효화된 후속 실패 재시도 보전을 반영했습니다.
  - `chat.css`·`modals.css` 끝 불필요한 빈 줄을 제거해 `git diff --check` 공백 검사를 통과하도록 정리했습니다.
  - 자동저장 회귀 수정: `useCaseWorkspace`의 저장 대기 큐가 한 번의 React 배치에서 20건을 넘는 문서 수정을 커밋해도 문서별 항목을 중복 없이 모두 보관하고, 처리한 항목만 정리하도록 바꿨습니다. 이전 `slice(-19)` 상한 때문에 함께 묶인 앞선 문서(예: A 1회·B 20회 수정)의 저장이 누락되던 문제를 고쳤으며, 수정·되돌리기·다시 실행이 같은 경로를 쓰고 변경 없는 updater의 undo/redo 보존, 자동저장 꺼짐 정책, 저장 실패 복구, Windows 종료 보호는 그대로 유지합니다.
  - CodeRabbit 후속 리뷰 반영: 네이티브 창 닫기가 아직 커밋되지 않은 `updateCaseById`·undo·redo 수정도 저장 대기 대상으로 확인하고 커밋을 기다린 뒤 판단하도록 했습니다. 설정 모달을 닫아도 읽기 시작한 MedDRA `.asc` 파일의 인덱싱과 완료·실패 알림이 계속 진행되도록 파일 읽기 직후의 마운트 검사를 제거하고, 두 경로의 회귀 테스트를 추가했습니다.
- 구조: 유지보수성을 위해 `SettingsModal`의 패널·상태 훅을 `components/modals/settings/`로, `useAiWorkflow`의 채팅 전송·첨삭·리뷰·진행 표시·제안 조작과 공통 최신 요청 판정(`isLatestScopedRequest`)을 `workspace/ai/`로 분리했습니다. 사례 인과성 조합·대표 등급 선택(`applyCaseCausalityFromFacts`, `selectRepresentativeCausalitySummary`)은 `workspace/caseCausality.ts`로, 타임라인 생성·시각 보완·정렬은 `domain/timeline.ts`로 추출하고, A4 검토의견 스타일 편집기(`components/a4/A4OpinionStyleEditor.tsx`)와 `chat.css`·`a4.css`·`modals.css` 스타일시트를 분리했습니다. 기능·기본값·저장 형식·임상 계산 결과는 그대로 유지하며 `useAiWorkflow`의 리뷰 중단·전환·질문·재시도 회귀 테스트와 Canvas/React `act` 경고 원인 수정을 함께 반영했습니다.
- UI/UX: 단일 Glass 크롬 테마(`clean` 단일화 및 예전 `warm`/`sage` 자동 정규화), 홈 화면 좌측 라일락 폴더 상세 미리보기·우측 목록 배치 전환 및 최초 실행 프리즘 오프닝(`adr_note_intro_seen_v1`), `<select>` 드롭다운 화살표 중앙 정렬·한글 단어 줄바꿈(`keep-all`), `#popCases` 버튼 기준 앵커링, `[질문 | 실행]` 2-way 토글, 캐릭터·상태 캡슐 통합(`최근 흐름` 문구 제거 및 완료 시 1줄 접힘), 회색 AI 말풍선(`#f2f4f8`), `확인 상태 검토 필요`·`reviewGate`·간편 설정 카드 상단 잘림 및 중복 버튼 정리를 반영했습니다.
- 구조: `tauriBridge.ts`를 `services/tauri/`의 저장·설정·AI·문헌·MedDRA·임상 모듈로 분리하고 모든 호출부를 전환했습니다. 문서 저장은 `services/tauri/save.ts`로 제한하고, 별칭·네임스페이스·재수출을 포함한 범용 `tauriInvoke` 우회도 경계 검사에서 막습니다. Rust `llm/request.rs`는 제공자별 요청 본문 조립(`request/providers.rs`)과 전송 파이프라인으로 나눴고, `useAiWorkflow`의 준비·취소 판정과 채팅 결과 적용을 `workspace/ai/`로 분리했습니다. 브리지 안의 별칭 변수와 상수로 분리한 문서 명령, 코어 모듈의 `export * as`·동적 import도 경계 검사에서 잡고, 타입 전용 재수출과 기본 import는 허용합니다.
- 구조화 등록번호의 전각·반각 표기를 양방향으로 감지해 원문 표기로 복원하고, 보호자명·보호자 이름·환자 이름 라벨을 수집·미리보기·프롬프트·Rust 마스킹에서 일치시켰습니다. 라벨이 붙은 등록번호와 정규식 검출은 위치별로 치환해 같은 숫자의 PMID·ISSN·용량과 주소 뒤 투약량 필드를 보존합니다. TS·Rust 공유 fixture는 64건입니다.
- 빈 주소 라벨 바로 뒤에 이어지는 `거주지`·`주소` 라벨과 `배송주소` 같은 복합 라벨을 라벨 위치와 다음 필드 경계를 같은 기준으로 판정해, 각 주소 값을 한 번만 치환하고 라벨·구분자·`투약량: 50mg` 필드를 보존합니다. 겹치거나 중첩된 치환 범위는 먼저 수집한 비겹침 범위만 적용해 남는 `]`와 Rust panic을 막고, 기존 토큰·전각 숫자·원문 복원을 유지합니다. 주소 값에 바로 붙은 임의의 한글은 라벨로 남기지 않고 값으로 가리며, `/ , ; |` 같은 명확한 구분자 뒤의 긴 복합 라벨만 보존합니다. CRLF 앞 구분자도 토큰 밖에 둡니다. 미리보기·IPC 실패 대체·모의 요청 본문과 공유 fixture 64건에서 확인합니다.
- 케이스에 구조화된 등록번호·생년월일·주소·연락처·보고자 값을 수동 추가 단어와 분리해 마스킹하고, 붙어 있거나 겹치는 등록번호·전각 숫자·라벨 변형·국가번호 전화를 Rust/TS 공유 사례로 검증했습니다. 긴 값을 먼저 가려 `1000`과 `10001234`가 함께 있어도 일부만 남지 않게 하고, 빈 주소는 다음 줄을 삼키지 않으며, 기존 마스킹 토큰과 프롬프트 구분자 내부는 치환하지 않습니다. 같은 값의 투약일·용량·PMID/ISSN은 보존하고, 원문 복원 결과도 확인합니다.
- 과거 사례 예시의 제목·EMR·상세·평가가 쓰기·첨삭·리뷰 프롬프트에 포함되고 읽기 전용에는 빠지는 현재 동작을 서로 다른 합성 표식으로 특성화했습니다. 현재 사례에 해당 값이 없으면 Rust 마스킹 뒤에도 표식이 남으며, 로컬용·외부용 예시 분리는 보류 결정으로 남겼습니다.
- A4 작업 배너가 시작 시점 값에 머물지 않고 실제 전송 시도가 바뀔 때마다 해당 작업의 제공자·모델·강도를 갱신합니다. 설정 모델이 비어 있으면 표시 목록의 첫 모델을 실제 시도 모델로 사용해 시작 배너와 시도 배너를 일치시키고, 구형 Gemini 3 Pro의 medium은 high로, 3.1 Pro는 medium으로 표시하며, 자동 선택이 확정되지 않으면 `선택 중`으로 표시합니다.
- PHI 전송 확인: 모델을 모르는 상태의 승인은 첫 확정 모델에 한 번만 적용하고, JSON 형식 재요청에서 다른 모델이 재탐지되면 다시 확인합니다. 형식 재요청 취소는 `phiCancelled`로 유지해 첫 응답을 정상 결과로 돌려주지 않습니다.
- 라벨이 붙은 주소가 이미 가려진 값으로 시작해도 뒤에 남은 동·호수와 상세주소를 추가로 가리고, 다음 `투약량`·`용량` 필드와 구분자는 보존합니다. 메타 주소가 없는 본문 주소도 투약량을 삼키지 않으며, TS 미리보기와 Rust 전송이 공유 fixture로 같은 결과를 냅니다. 주소 안의 `전화국로`·`Telegraph Road`·`휴대리`와 독립된 `전화`·`Tel`·`휴대` 라벨을 구분하고, 120자를 넘는 주소 끝과 여러 줄 주소의 두 번째 줄까지 가립니다. 여러 줄 범위는 한 원문에서 모아 일괄 치환하고 토큰에는 원문 표기(전각 숫자 포함)를 저장해 복원합니다. 한 줄에 주소 라벨이 둘 이상이면 연락처·투약량·비고 뒤에서도 다음 주소 라벨을 계속 찾아 모두 가리고, 같은 줄에서 수집한 범위를 겹치지 않게 한 번에 치환하며 구분자와 투약량은 보존합니다.
- 모달의 Esc 닫기는 `Modals`가 한 번만 처리하고, 한글 IME 조합 중에는 닫지 않습니다. 설정 모달이 다른 모달 뒤에 마운트된 상태에서도 리스너가 중복되지 않아 한 번의 Esc로 한 화면만 닫힙니다. 모달을 닫거나 전환할 때 조합 상태를 정리해, 조합이 끝난 뒤 다시 연 모달에서도 Esc가 한 번에 닫습니다.
- MedDRA 2단계 AI 용어 해석은 공통 채팅 전송 경로를 재사용해 PHI 승인·시도 게이트·취소·진행 표시·낮은 추론 강도를 같은 방식으로 유지합니다. 쓰기 요청 판정은 하나의 규칙으로 합쳐 본문 미반영 안내와 형식 재요청이 같은 기준을 씁니다.
- 전송 전 확인이 켜진 상태에서 로컬 AI 실패 뒤 외부 AI로 전환하거나 자동 선택이 다시 탐지될 때, 실제 제공자·모델을 확인한 뒤에만 외부 호출을 시작합니다. 같은 요청·수신처·모델 재시도는 확인을 재사용하고, 같은 제공자라도 모델이 바뀌면 다시 확인하며, 취소하면 이후 전환을 중단합니다. 다른 수신처에서 추가한 단어와 가린 이미지는 현재 요청의 가림 상태로 유지합니다.
- MedDRA 오타 폴백에서 서로 다른 코드가 같은 최단거리로 동점이면 한 코드를 자동 확정하지 않고 모든 코드를 결정적 순서로 후보 표시합니다. 후보는 기존 상위 3건이 아니라 최단거리에 해당하는 코드만 남기며, 이 후보만 있는 항목은 추가 AI 해석으로 보내지 않고 보고서 표를 바꾸지 않습니다.
- 구조: 임상 계산·응답 적용·채팅 판정의 순수 계산 `evalChecklist`·`adrUpdate`·`chatActions`를 `src/domain/`으로 옮기고, `checkBoundaries`가 domain의 React·Tauri 역참조를 차단하도록 확장했습니다. 도메인 커버리지 하한(문장 78·분기 70·함수 78·줄 82)과 `npm run test:coverage`를 추가했습니다.
- 구조: `RightPanel`의 타임라인·문헌·인용과 `Modals`의 설정·평가·타임라인·근거를 `components/rightpanel/`·`components/modals/`로 분리하고, `Modals`는 모달 선택만 담당하는 레지스트리로 줄였습니다. 화면 동작과 동일한 137개 통합 테스트가 통과합니다.
- 구조: 채팅 입력·메시지 목록을 `components/chat/`, A4 환자·이상반응·의심약·병용약 표를 `components/a4/`로 분리하고, `app.css`를 `settings.css`·`library.css`·`review.css`로 나눴습니다. 한글 IME·캐럿·되돌리기·좁은 화면 동작은 기존 테스트와 브라우저 검사로 확인했습니다.
- 테스트 구조: 6,509줄 `workspace.test.tsx`를 저장·복구, 쓰기·첨삭, 리뷰·평가, 채팅·설정 테스트 파일과 공유 harness로 나눴습니다. `scripts/quality.mjs` 빠른 검사 영역이 분할 파일을 직접 가리키며, 분할 전후 137개 테스트 이름과 수를 대조했습니다.
- 좁은 화면에서 채팅 실행 모드와 첨삭 버튼이 줄바꿈되도록 하고, 확인 질문을 문서 흐름 안에 배치했습니다.
- 확인 질문의 `판단 좀 해줘`·`이 질문은 네가 판단해줘`·`이 질문 어떻게 답해야 해?`·`지침을 보고 판단해줘` 같은 요청은 답변이나 공통 규칙으로 저장하지 않고 현재 보고서 근거의 읽기 전용 AI 평가 1회로 보냅니다. `담당의가 평가함`은 답변으로 저장하고 일반 채팅의 날짜 조회는 유지합니다.
- 일반 채팅의 `앞으로 합성약 A 복용 시간을 기록해줘`·`이 환자의 발진 사진도 앞으로 기록해줘` 같은 임상·현재 환자 지시는 공통 작성 규칙으로 저장하지 않습니다. `앞으로`는 시간 범위일 뿐 적용 범위가 아니며, `앞으로 모든 보고서는 존댓말로 해줘`처럼 모든 보고서 범위의 문체 변경을 명시한 경우만 공통 규칙으로 저장합니다.
- 보고서 한정 규칙의 전역 승격도 같은 적용 범위 기준을 씁니다. `이 환자에게는 앞으로도 그렇게 해줘`는 승격하지 않고, `앞으로 모든 보고서에도 그렇게 해줘`처럼 모든 보고서 범위를 명시한 경우만 직전 한정 규칙을 공통 규칙으로 1건 승격합니다. `모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘`·`모든 보고서에는 적용하지는 말고 이 환자에게만 그렇게 해줘`·`모든 보고서에는 이 규칙을 적용하지 말고 이 환자에게만 그렇게 해줘`·`모든 보고서에는 똑같이 적용하지 말고 이 환자에게만 그렇게 해줘`·`이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야.`처럼 전역 범위를 부정하고 최종 대상을 현재 환자로 한정한 문장은 범위 표현이 들어 있어도 승격하지 않습니다. 승격은 범위·참조·동사가 한 절 안에 있는 명시적 전역 적용 요청일 때만 판정합니다. 한 입력에 현재 환자 지시와 새 전역 규칙이 함께 있으면 환자 한정 지시는 분리하고, 적용 범위가 같은 문장·연결절은 함께 저장합니다. `이 환자에게만 합성약 B 복용 여부를 기록해줘. 앞으로 모든 보고서는 존댓말로 작성해줘.`는 순서와 무관하게 문체 지시만 저장하고, `앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.`와 `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.`는 각각 두 문장·연결절을 모두 보존합니다. 반대로 `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 이 환자의 발진 사진은 이번에만 첨부해줘.`처럼 연결어 뒤가 현재 환자·이번 요청에 한정되면 연결어 앞까지만 저장합니다. `이번에만 존댓말로 써줘`·`이번 요청에만 존댓말로 써줘.`처럼 이번 요청으로 범위를 한정한 일회성 문체 지시는 공통 규칙으로 저장하지 않으며, 같은 입력에 `앞으로 모든 보고서는 존댓말로 작성해줘.` 같은 전역 지시가 함께 있으면 그 전역 규칙 절만 저장합니다. 반대로 `앞으로 모든 보고서에서 환자 이름은 제외해줘`·`앞으로 모든 보고서에서 중복 문장은 제외해줘`처럼 모든 보고서에 적용할 제외 규칙은 범위 부정이 아니므로 새 공통 규칙으로 저장합니다.
- 대체원인 답변은 약물 존재를 부정한 답변(`병용약 B 없음`)과 약물은 있으나 원인에서 배제한 답변(`복용했으나 발진 원인에서는 배제함`, `병용약 B와 발진은 관련 없음`)을 구분합니다. 존재 부정은 B가 표에 새로 생기면 다시 열고, 인과성 부정은 무관한 병용약 C가 추가돼도 완료 상태를 유지합니다. 저장된 `structuredValue`가 `none`이어도 답변 문구가 복용을 인정하거나 관계만 부정했다면 약물이 없었다고 해석하지 않으며, 기존 저장 답변도 같은 기준으로 읽습니다.
- 첨삭 제안·리뷰 적용 시 이번 작업이 실제로 건드린 답변만 최종 값과 대조해, 값이 같은 답변과 무관한 수정은 유지하고 충돌한 답변만 다시 엽니다.
- 이상반응 중대성을 선택하지 않은 새 행은 요약에 `SAE 미확인`으로 표시하고, 모든 행이 `비중대`로 명시된 경우만 비중대로 요약합니다. 기존 저장 보고서의 `비중대` 값은 명시적 입력으로 유지합니다.
- 검토의견은 의심약과 보고된 이상반응의 관계에 초점을 맞추며 AI와 최종 규칙 등급이 다르면 해당 쌍의 확인을 안내합니다.
- MedDRA 코드 조회 뒤 같은 대화에서 `오심은?`·`구역 찾아봐`처럼 용어만 이어 물으면 직전 맥락으로 새 용어를 로컬 DB에서 다시 조회합니다. `고마워`·`본문 요약해줘`는 일반 채팅 경로로 보내고, `앞으로 모든 보고서는 존댓말로 해줘` 같은 규칙 명령은 한 번만 공통 규칙으로 저장하며, `이전 답변 다시 보여줘` 같은 대화 재생 요청은 일반 채팅으로 처리합니다. 두 경우 모두 MedDRA 검색을 실행하지 않습니다. `구역 메드라 코드, 오심 메드라 코드 알려줘`처럼 명시적으로 요청하면 직전 대화와 무관하게 두 검색어를 모두 조회합니다. 문장이 짧다는 이유만으로 조회로 보내지 않고 조사 질문·명시적 조회 표현이 있을 때만 후속 조회로 인정합니다. 한 줄에 반복된 코드 요청과 번호 목록 안의 쉼표도 각 용어로 나누며, 조회가 안 될 때는 실제 실행 기록으로 미실행·DB 미등록·검색어 없음·검색 후 일치 항목 없음·결과 있음을 구분해 안내합니다. 설명 메시지는 조회 성공 기록으로 재해석하지 않아 `왜 조회가 안 되지?`를 두 번 물어도 같은 실행 결과를 설명합니다.

## [0.1.25] - 2026-12-11

### Added

- README를 다시 쓰고 영문판 `README.en.md`를 추가했습니다. 상단 임상 면책, 개인정보·데이터 절, OS별 다운로드 표, 변경이력 링크를 포함합니다.
- `CONTRIBUTING.md`를 추가했습니다. 빌드·검증 방법, 문서 갱신 규칙, 릴리스 체크리스트를 짧게 정리했습니다.
- 문서 검사 CI(`.github/workflows/docs.yml`)를 추가했습니다. README에 버전 숫자를 하드코딩하지 않았는지, 내부 링크가 깨지지 않았는지 검사합니다.

### Fixed

- 스트리밍 검토 요지 문구 삽입을 호출부가 `injectStreamReviewBrief`로 명시하도록 했습니다. 쓰기·첨삭·리뷰·형식 재요청은 삽입하고, 일반 질문·읽기 전용·표현 다듬기·규칙 제안은 넣지 않습니다. 플래그를 생략한 기존 Rust 요청은 종전 프롬프트 패턴 폴백을 유지합니다.
- CTCAE v6.0 반구진성 발진 안내의 G2·G3 문구를 공식 Excel과 일치하도록 고쳤습니다. G2는 ‘경미한 증상’, G3는 ‘BSA >50% 또는 중등도·중증 증상’이며, 공식 행에 없는 ADL 제한 문구를 제거했습니다.
- ANC 파서가 한국어 `이하`와 `미만`을 같은 값(경계값-1)으로 처리하던 문제를 고쳤습니다. 이제 상한 비교에 `≤`·`이하`는 경계값을 포함하고 `<`·`미만`은 경계값을 제외하며, 100·500·1000·1500 경계와 단위 환산·퍼센트 제외를 테스트합니다. 상한 표기와 실제 측정값은 `AncReading.bound`로 구분합니다.
- 한국형·Naranjo 문항의 점수나 메모를 수동 수정한 뒤 재평가해도 잠긴 문항이 초기화되던 문제를 고쳤습니다. 잠긴 문항은 점수·메모·상태를 보존하고 열린 문항과 총점만 다시 계산하며, 데스크톱 `existingLocked`·호출 실패 폴백·웹 폴백과 쌍별 문항에 같은 규칙을 적용합니다.
- CTCAE 등급 판정을 NCI CTCAE v6.0 기준으로 정리했습니다. 등급은 1~5 범위만 표시하고 범위 밖은 미평가로 처리하며, WHO-UMC Probable은 대체 원인이 명시적으로 배제될 때만 부여합니다. ANC G1·G2 경계 추론을 추가했습니다. (#81, #87)
- KAERS 공식 선택값을 정규화했습니다. 결과·중대성 값이 공식 선택 문자열과 다른 값으로 저장되던 문제를 고치고, 연도를 보존하며, E2B 부분 날짜(`YYYY`, `YYYY-MM`)를 허용합니다. (#82)
- 채팅 의도 정규식·루비 오프셋 보정·IME 보호를 고쳤습니다. 오른쪽 패널의 확인 질문은 기본 접힘 상태로 표시합니다. (#83)
- LLM 자동 추론 강도 라우팅과 채팅 단계 해석, 기본 모델 동기화를 고쳤습니다. (#84)
- Rust 추론 강도 라우팅을 대소문자 구분 없이 처리하고, Ollama 임베딩·비전 모델 필터와 Codex MCP 가드를 강화했습니다. CLI 추론 강도에서 도달할 수 없는 `xhigh`/`max`를 제거했습니다. (#85)
- 복합제 두 번째 성분 보존, DUR 다중 항목, MedDRA upsert, 라벨이 붙은 영문 PHI 마스킹을 지원합니다. (#86)

### Changed

- 첨삭·리뷰 프롬프트가 본문과 EMR 원문을 각각 앞 12,000자까지만 AI에 전달하고 초과분은 생략 안내와 함께 제외한다는 점을 문서에 명시했습니다. (H15-B1, `docs/development-wiki/workspace.md` 정정)
- `docs/development-wiki/verification-history.md`에 2026-12-01~10 검증 기록을 추가했습니다.
