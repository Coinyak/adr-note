// 표준 입력으로 받은 리뷰 요청을 로컬 Ollama에 보내고 답변만 출력한다. 요청 본문은 앱(providers.rs)과 같은 모양이다.
import { text } from 'node:stream/consumers';

const model = process.env.ADR_EVAL_MODEL ?? '';
if (!/[:-]cloud$/i.test(model)) throw new Error('클라우드 모델만 지원합니다. 앱은 로컬 모델에 문맥 길이(num_ctx)를 따로 보내므로 요청이 달라집니다.');
const { systemPrompt, userPrompt, reasoningEffort } = JSON.parse(await text(process.stdin));
const think = { high: true, medium: true, low: false }[reasoningEffort];
const response = await fetch('http://127.0.0.1:11434/api/chat', {
  method: 'POST',
  body: JSON.stringify({
    model,
    stream: true,
    think,
    messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
  }),
});
if (!response.ok) throw new Error(`Ollama ${response.status}: ${await response.text()}`);
const events = (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
const last = events.at(-1);
if (last.done !== true) throw new Error(`답변이 중간에 끊겼습니다: ${last.error ?? '완료 신호 없음'}`);
process.stdout.write(events.map((event) => event.message?.content ?? '').join(''));
