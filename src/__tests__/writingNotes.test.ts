import { describe, expect, test } from 'vitest';
import { captureSelectionOffsets, captureWritingAnchor, findWritingAnchor, makeWritingAnchorRange } from '../utils/writingNotes';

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

  test('문서 경계가 같아졌다는 이유만으로 삭제한 반복 구절을 다른 문장에 연결하지 않는다', () => {
    const editor = document.createElement('div');
    editor.textContent = '가상약 A 발진 기록\n가상약 B 발진 기록';
    const selection = document.createRange();
    const start = editor.textContent.lastIndexOf('발진 기록');
    selection.setStart(editor.firstChild!, start);
    selection.setEnd(editor.firstChild!, start + '발진 기록'.length);
    const anchor = captureWritingAnchor(editor, selection)!;

    expect(findWritingAnchor('가상약 A 발진 기록', anchor)).toBeNull();
  });

  test('뒷부분이 같은 반복 구절도 원래의 앞부분이 사라지면 재연결하지 않는다', () => {
    const editor = document.createElement('div');
    const suffix = ' 같은 서식으로 추적 경과를 기록하고 추가 확인 결과를 남깁니다. 참고 문장이 더 이어집니다.';
    editor.textContent = `가상약 A 발진 기록${suffix}\n가상약 B 발진 기록${suffix}`;
    const selection = document.createRange();
    const start = editor.textContent.indexOf('발진 기록');
    selection.setStart(editor.firstChild!, start);
    selection.setEnd(editor.firstChild!, start + '발진 기록'.length);
    const anchor = captureWritingAnchor(editor, selection)!;

    expect(findWritingAnchor(`가상약 B 발진 기록${suffix}`, anchor)).toBeNull();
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

  test('selected DOM range keeps exact plain-text offsets across multiple lines', () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<div>첫째 줄</div><div>둘째 줄 선택</div><div>셋째 줄</div>';
    const selection = document.createRange();
    selection.setStart(editor.children[1].firstChild!, 0);
    selection.setEnd(editor.children[1].firstChild!, '둘째 줄'.length);
    expect(captureSelectionOffsets(editor, selection)).toEqual({
      start: '첫째 줄\n'.length,
      end: '첫째 줄\n둘째 줄'.length,
    });
  });
});
