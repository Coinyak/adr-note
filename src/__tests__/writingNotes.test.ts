import { describe, expect, test } from 'vitest';
import { captureWritingAnchor, findWritingAnchor, makeWritingAnchorRange } from '../utils/writingNotes';

describe('A4 본문 메모 위치', () => {
  test('앞에 문장을 추가해도 같은 구절의 올바른 반복 위치를 찾는다', () => {
    const editor = document.createElement('div');
    const first = '첫 번째 기록에서 같은 구절을 사용했습니다. ';
    const chosen = '이 구역에만 붙일 같은 구절';
    editor.textContent = first + chosen + ' 뒤에 메모와 관련된 내용이 있습니다.';
    const selection = document.createRange();
    const begin = first.length + chosen.indexOf('같은 구절');
    selection.setStart(editor.firstChild!, begin);
    selection.setEnd(editor.firstChild!, begin + '같은 구절'.length);

    const anchor = captureWritingAnchor(editor, selection)!;
    const prefix = '새 첫 문장. ';
    editor.textContent = prefix + editor.textContent;
    const recovered = findWritingAnchor(editor.textContent, anchor);

    expect(recovered).toBe(prefix.length + begin);
    expect(makeWritingAnchorRange(editor, recovered!, anchor.text.length)?.toString()).toBe('같은 구절');
  });

  test('선택한 반복 구절을 지우면 남은 같은 글자로 메모를 옮기지 않는다', () => {
    const editor = document.createElement('div');
    const first = '관계없는 기록의 같은 구절. 독립된 내용. ';
    const chosen = '구분된 문단 속의 같은 구절';
    editor.textContent = first + chosen + ' 뒤에 메모와 관련된 내용이 있습니다.';
    const selection = document.createRange();
    const begin = first.length + chosen.indexOf('같은 구절');
    selection.setStart(editor.firstChild!, begin);
    selection.setEnd(editor.firstChild!, begin + '같은 구절'.length);

    const anchor = captureWritingAnchor(editor, selection)!;
    expect(findWritingAnchor(first, anchor)).toBeNull();
  });

  test('여러 줄에 걸쳐 고른 구절을 개행이 삽입된 본문에서 찾는다', () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<div>여러 줄</div><div>에 걸친 구절</div>';
    const selection = document.createRange();
    selection.setStart(editor.firstChild!.firstChild!, 0);
    selection.setEnd(editor.lastChild!.firstChild!, '에 걸친 구절'.length);
    const anchor = captureWritingAnchor(editor, selection)!;

    editor.textContent = '앞 문장. 여러 줄\n에 걸친 구절 끝.';
    const recovered = findWritingAnchor(editor.textContent, anchor);
    expect(recovered).toBe('앞 문장. '.length);
    expect(makeWritingAnchorRange(editor, recovered!, anchor.text.length)?.toString()).toBe('여러 줄\n에 걸친 구절');
  });
});
