import {Notice, PluginSettingTab, Setting} from 'obsidian';
import type {Plugin, ToggleComponent} from 'obsidian';
import {label} from './language';
import type {DrawingPreference} from './drawing-preference';

export class DrawingSettingsTab extends PluginSettingTab {
  constructor(
    plugin: Plugin,
    private readonly preference: DrawingPreference,
  ) {
    super(plugin.app, plugin);
  }

  getSettingDefinitions() {
    return [
      {
        name: label(
          '显示 Excalidraw 绘图按钮',
          'Show Excalidraw drawing button',
        ),
        desc: label(
          '启用 Excalidraw 插件后，可从画布底栏原地新建或编辑绘图。关闭此按钮后，仍可用命令编辑已有绘图。',
          'With the Excalidraw plugin enabled, create or edit drawings from the canvas toolbar. The command to edit an existing drawing stays available when the button is hidden.',
        ),
        render: (setting: Setting) => {
          setting.addToggle(toggle => this.bindToggle(toggle));
        },
      },
    ];
  }

  private bindToggle(toggle: ToggleComponent) {
    toggle.setValue(this.preference.enabled).onChange(enabled => {
      try {
        this.preference.set(enabled);
      } catch {
        toggle.setValue(this.preference.enabled);
        new Notice(
          label(
            '无法保存绘图按钮设置。',
            'Could not save the drawing button preference.',
          ),
        );
      }
    });
  }

  // Obsidian versions before 1.13 ask the plugin to render the tab itself.
  display() {
    this.containerEl.empty();
    for (const {name, desc, render} of this.getSettingDefinitions()) {
      render(new Setting(this.containerEl).setName(name).setDesc(desc));
    }
  }
}
