import { useState, type Ref } from 'react';
import type { PatientInfoSet } from '../types/adr';
import { DEFAULT_PATIENT_INFO_SETS } from '../utils/patientInfo';

interface PatientInfoSetsProps {
  panelRef: Ref<HTMLElement>;
  customSets: PatientInfoSet[];
  onChangeSets: (sets: PatientInfoSet[]) => void;
  onApply: (fields: string[]) => void;
  onClose: () => void;
}

interface SetDraft {
  id?: string;
  name: string;
  fieldLines: string;
}

export function PatientInfoSets({ panelRef, customSets, onChangeSets, onApply, onClose }: PatientInfoSetsProps) {
  const [selectedId, setSelectedId] = useState(DEFAULT_PATIENT_INFO_SETS[0].id);
  const [draft, setDraft] = useState<SetDraft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const available = [...DEFAULT_PATIENT_INFO_SETS, ...customSets];
  const selected = available.find((set) => set.id === selectedId) ?? available[0];

  const name = draft?.name.trim() ?? '';
  const fields = [...new Set(draft?.fieldLines.split(/\r?\n/).map((field) => field.trim()).filter(Boolean))];
  const duplicateName = available.some((set) => set.id !== draft?.id && set.name === name);

  const save = () => {
    if (!draft || confirmDelete || !name || fields.length === 0 || duplicateName) return;
    const saved = { id: draft.id ?? `patient-set-${crypto.randomUUID()}`, name, fields };
    onChangeSets(draft.id ? customSets.map((set) => set.id === saved.id ? saved : set) : [...customSets, saved]);
    setSelectedId(saved.id);
    setDraft(null);
  };

  return (
    <section
      className="card patient-set-panel"
      ref={panelRef}
      tabIndex={-1}
      aria-labelledby="patient-set-title"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="card-head">
        <h3 className="card-title" id="patient-set-title">환자 정보 세트</h3>
        <button type="button" className="icon-xs" aria-label="환자 정보 세트 닫기" onClick={onClose}>✕</button>
      </div>
      {draft ? (
        <form className="patient-set-content" onSubmit={(event) => { event.preventDefault(); save(); }}>
          <label>
            세트 이름
            <input
              className="field-inp"
              placeholder="예: 외래 이상반응 보고"
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              autoFocus
            />
          </label>
          {duplicateName && <p className="patient-set-note" role="status">이미 사용 중인 이름입니다.</p>}
          <label>
            항목 이름
            <textarea
              className="field-inp"
              rows={6}
              placeholder={'예:\n성명\n진료과\n증상발현일\n보고자'}
              value={draft.fieldLines}
              onChange={(event) => setDraft({ ...draft, fieldLines: event.target.value })}
            />
          </label>
          <p className="patient-set-note">한 줄에 한 항목씩, 표에 넣을 순서대로 적으세요. 세트에는 항목 이름만 저장됩니다.</p>
          {confirmDelete ? (
            <div className="patient-set-actions">
              <span>이 세트를 삭제할까요?</span>
              <button type="button" className="btn-ghost-sm" onClick={() => setConfirmDelete(false)}>취소</button>
              <button type="button" className="btn-primary-sm" onClick={() => {
                onChangeSets(customSets.filter((set) => set.id !== draft.id));
                setSelectedId(DEFAULT_PATIENT_INFO_SETS[0].id);
                setConfirmDelete(false);
                setDraft(null);
              }}>삭제</button>
            </div>
          ) : (
            <div className="patient-set-actions">
              {draft.id && <button type="button" className="btn-ghost-sm" onClick={() => setConfirmDelete(true)}>세트 삭제</button>}
              <button type="button" className="btn-ghost-sm" onClick={() => setDraft(null)}>뒤로</button>
              <button type="submit" className="btn-primary-sm" disabled={!name || fields.length === 0 || duplicateName}>세트 저장</button>
            </div>
          )}
        </form>
      ) : (
        <div className="patient-set-content">
          <label>
            사용할 세트
            <select className="field-inp" value={selected.id} onChange={(event) => setSelectedId(event.target.value)}>
              {available.map((set) => <option key={set.id} value={set.id}>{set.name}</option>)}
            </select>
          </label>
          <ul className="patient-set-preview" aria-label="세트의 항목">
            {selected.fields.map((field) => <li key={field}>{field}</li>)}
          </ul>
          <p className="patient-set-note">선택한 항목이 순서대로 들어가며, 이미 입력한 값은 유지됩니다.</p>
          <div className="patient-set-actions">
            <button type="button" className="btn-ghost-sm" onClick={() => setDraft({ name: '', fieldLines: '' })}>새 세트</button>
            {customSets.some((set) => set.id === selected.id) && (
              <button type="button" className="btn-ghost-sm" onClick={() => setDraft({ id: selected.id, name: selected.name, fieldLines: selected.fields.join('\n') })}>세트 편집</button>
            )}
            <button type="button" className="btn-primary-sm" onClick={() => onApply(selected.fields)}>표 넣기</button>
          </div>
        </div>
      )}
    </section>
  );
}
