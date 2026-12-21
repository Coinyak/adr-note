import React from 'react';
import type { MeddraChatTable } from '../../types/meddra';
import { ChatMarkdown } from '../ChatMarkdown';
import { MeddraLltTable } from './MeddraLltTable';

export const MeddraChatResult: React.FC<{ table: MeddraChatTable }> = ({ table }) => {
  const hasRows = table.rows.length > 0;
  return (
    <div className="meddra-chat-result" data-testid="meddra-chat-result">
      {table.title && <div className="meddra-chat-title">{table.title}</div>}
      {hasRows && (
        <MeddraLltTable
          rows={table.rows}
          variant="chat"
          ariaLabel="MedDRA LLT 조회 결과"
        />
      )}
      {table.notes && table.notes.length > 0 && (
        <div className="meddra-chat-notes">
          {table.notes.map((note, index) => (
            <ChatMarkdown key={`note-${index}`} text={note} />
          ))}
        </div>
      )}
      {table.footer && <div className="meddra-chat-footer">{table.footer}</div>}
    </div>
  );
};
