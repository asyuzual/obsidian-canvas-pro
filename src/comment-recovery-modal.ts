import {Modal, Notice} from 'obsidian';
import {drafts, removeDraft} from './comment-recovery';
import {label} from './language';

export class RecoveryModal extends Modal {
  onOpen() {
    this.setTitle(label('恢复评论草稿', 'Recover comment drafts'));
    const el = this.contentEl;
    el.empty();
    try {
      const rows = drafts(this.app);
      if (!rows.length)
        el.createEl('p', {
          text: label('没有未保存的评论。', 'No unsaved comments.'),
        });
      for (const row of rows) {
        el.createEl('h4', {
          text: row.path + ' · ' + new Date(row.time).toLocaleString(),
        });
        el.createEl('blockquote', {text: row.quote});
        const input = el.createEl('textarea', {
          cls: 'canvas-lod-recovery-text',
        });
        input.readOnly = true;
        input.value = row.text;
        input.rows = 4;
        const actions = el.createDiv({cls: 'modal-button-container'});
        const copy = actions.createEl('button', {
          text: label('复制草稿', 'Copy draft'),
        });
        copy.onclick = () => {
          input.select();
          void input.ownerDocument
            .defaultView!.navigator.clipboard.writeText(row.text)
            .then(() => {
              copy.setText(label('已复制', 'Copied'));
            })
            .catch(
              () =>
                new Notice(
                  label(
                    '请手动复制选中文字。',
                    'Copy the selected text manually.',
                  ),
                ),
            );
        };
        const remove = actions.createEl('button', {
          text: label('删除草稿', 'Delete draft'),
        });
        remove.onclick = () => {
          remove.setText(label('再次点击确认删除', 'Click again to delete'));
          remove.onclick = () => {
            removeDraft(this.app, row.id);
            this.onOpen();
          };
        };
      }
    } catch {
      el.createEl('p', {
        text: label(
          '无法读取草稿，已保留本地记录。',
          'Drafts could not be read. Local records have been kept.',
        ),
      });
    }
  }
}
