import React, { useState } from 'react';
import { registerMcpClientSafe } from '../../../services/tauri/settings';

const MCP_CLIENTS = ['ChatGPT Desktop (Codex)', 'Claude Desktop', 'Antigravity / Cursor'] as const;

export const McpSettingsPanel: React.FC<{
  onToast: (message: string) => void;
  mcpLog?: string;
  setMcpLog?: (msg: string) => void;
}> = ({ onToast, mcpLog: controlledLog, setMcpLog: setControlledLog }) => {
  const [localLog, setLocalLog] = useState('등록 상태는 이 화면에서 확인할 수 없습니다.');
  const mcpLog = controlledLog ?? localLog;
  const setMcpLog = setControlledLog ?? setLocalLog;

  return (
    <>
      <div className="card">
        <div className="card-head"><strong>다른 앱에서 ADR Note 도구 사용하기</strong></div>
        <p>Codex·Claude 등에서 ADR Note 도구를 사용할 수 있습니다.</p>
        <ul style={{ margin: '6px 0 0', paddingLeft: 20 }}>
          <li>주의해야 할 의학 약어 검사</li>
          <li>약물 정보 사이트 링크 생성</li>
          <li>로컬 MedDRA 용어 검색</li>
        </ul>
      </div>
      <p style={{ color: 'var(--ink-soft)' }}>설정 저장 후 해당 앱에서 연결을 확인하세요.</p>
      <div className="two-col">
        {MCP_CLIENTS.map((cli) => (
          <div key={cli} className="card">
            <div className="card-head"><strong>{cli === 'ChatGPT Desktop (Codex)' ? 'Codex' : cli}</strong></div>
            <button
              type="button"
              className="btn-xs primary"
              onClick={async () => {
                try {
                  const res = await registerMcpClientSafe(cli);
                  const msg = res
                    ? `${cli === 'ChatGPT Desktop (Codex)' ? 'Codex' : cli}에 ADR Note 도구 설정을 저장했습니다 (${res.configPath}). 해당 앱에서 실제 연결을 확인해 주세요.`
                    : '데스크톱 앱에서 등록해 주세요.';
                  setMcpLog(msg);
                  onToast(msg);
                } catch (error) {
                  const msg = `다른 앱에 도구 설정 저장 실패: ${String(error)}`;
                  setMcpLog(msg);
                  onToast(msg);
                }
              }}
            >
              사용 설정 저장
            </button>
          </div>
        ))}
      </div>
      <div className="card" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>{mcpLog}</div>
    </>
  );
};
