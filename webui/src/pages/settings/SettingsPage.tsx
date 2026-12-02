import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { ChevronDown, Lightbulb, Bot, Globe, KeyRound, Palette, Undo2, Plus, Pencil, Trash2, Terminal, FolderInput, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Column } from '@/components/Column';
import { NumberInput, SegmentedControl, SelectInput } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { TIPS } from '@/config/tips';
import { apiBase } from '@/api/base';
import { useSettings, type ChatDefaults } from '@/settings/SettingsContext';
import { LOCALES, useT } from '@/i18n';
import { clearSearchKey, getSearchConfig, saveSearchKey } from '@/api/search';
import { addDataRoot, listDataRoots, removeDataRoot } from '@/api/dataRoots';
import { newPromptId, PRESET_SYSTEM_PROMPTS, type SystemPromptsState } from '@/store/systemPrompts';
import { cn } from 'cn';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { deleteModel, listModels, saveModel, type ModelConfig } from '@/api/models';
import { ColorSchemeEditor } from './ColorSchemeEditor';

/** 模型配置表单态：编辑已有模型时 id 只读（id 是主键，改名等于新增一份配置） */
interface Draft extends ModelConfig {
  editing: boolean;
}

const EMPTY_DRAFT: Draft = {
  id: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  note: '',
  editing: false,
};

/**
 * 偏好设置。
 *
 * 走的是「一行一件事」的排法，不套表单——这些开关彼此独立，
 * 套一层表单只会多出提交按钮和校验状态两样不需要的东西。改完即生效。
 */
export function SettingsPage() {
  const { settings, update, reset, tipsDismissed, mode } = useSettings();
  const { t, locale, setLocale } = useT();

  /*
   * 侧栏 MS Token 入口带 #ms-token 锚点跳进来：滚到 ModelScope 令牌分组。
   * hash 变化即重定位。
   */
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash]);

  /*
   * hub 锁定态与实际生效值（服务端 /api/hub）：启动时设了 TRAINBENCH_HUB 的
   * 集成部署把 hub 定死在环境里——设置页禁用开关并按 env 实际值显示
   * （settings 里可能残留锁定前手动切过的旧值，显示以 env 为准），
   * 即便绕过页面改文件也会被 env 覆盖。
   */
  const [hubEnv, setHubEnv] = useState<{ hub?: 'ms' | 'hf'; locked: boolean }>({ locked: false });
  useEffect(() => {
    let alive = true;
    fetch(`${apiBase()}/api/hub`)
      .then((r) => (r.ok ? r.json() : { locked: false }))
      .then((b: { hub?: 'ms' | 'hf'; locked?: boolean }) => {
        if (alive) setHubEnv({ hub: b.hub, locked: b.locked === true });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  /*
   * 联网搜索的 key 不走 SettingsContext（localStorage）：key 只能存运行机器
   * （~/.trainbench/search.json，模型配置同款铁律），这里只是它的管理界面。
   * hasKey 只表达「配没配」，明文永远不出服务端。
   */
  const [hasKey, setHasKey] = useState(false);
  const [tavilyKey, setTavilyKey] = useState('');

  /*
   * 外部数据目录（机器侧 ~/.trainbench/data-roots.json，与搜索 key 同一铁律）：
   * 登记给 agent 文件工具只读探查原始数据用的本机目录。这里只是它的管理界面。
   */
  const [dataRoots, setDataRoots] = useState<string[]>([]);
  const [rootInput, setRootInput] = useState('');

  /*
   * 模型配置（机器侧 models.json，与搜索 key 同一铁律）：对话页下拉读这里。
   * 部署页起的本地服务由部署页自己登记/摘除（note「swift 部署」），不在此展示——
   * 列表只出手动登记的 OpenAI 兼容连接。展览模式机器侧只读（写入服务端 403）。
   */
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const manualModels = models.filter((m) => m.note !== 'swift 部署');

  const refreshModels = useCallback(async () => {
    try {
      setModels(await listModels());
    } catch (e) {
      toast.error(String(e));
    }
  }, []);

  const submitModel = async () => {
    if (!draft) return;
    if (!draft.id.trim() || !draft.baseUrl.trim() || !draft.model.trim()) {
      toast.error(t('md.errRequired'));
      return;
    }
    try {
      await saveModel({ ...draft, id: draft.id.trim() });
      toast.success(t('common.saved', { name: draft.id.trim() }));
      setDraft(null);
      await refreshModels();
    } catch (e) {
      toast.error(String(e));
    }
  };

  /*
   * System 提示词库活在全局设置里（机器侧持久）；改完即存（防抖 POST）即生效
   * ——对话页每次发送现读。
   */
  const sysPrompts = settings.systemPrompts;
  const persistPrompts = (next: SystemPromptsState) => update('systemPrompts', next);
  const updatePrompt = (id: string, patch: Partial<{ name: string; text: string }>) =>
    persistPrompts({
      ...sysPrompts,
      prompts: sysPrompts.prompts.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  const removePrompt = (id: string) => {
    if (sysPrompts.prompts.length <= 1) {
      toast.warning(t('settings.keepOnePrompt'));
      return;
    }
    const prompts = sysPrompts.prompts.filter((p) => p.id !== id);
    const fallback = prompts[0].id;
    persistPrompts({
      ...sysPrompts,
      prompts,
      baseId: sysPrompts.baseId === id ? fallback : sysPrompts.baseId,
      researchId: sysPrompts.researchId === id ? fallback : sysPrompts.researchId,
    });
  };
  const addPrompt = () =>
    persistPrompts({
      ...sysPrompts,
      prompts: [
        ...sysPrompts.prompts,
        { id: newPromptId(sysPrompts.prompts), name: t('settings.customPromptName', { n: sysPrompts.prompts.length - 1 }), text: '' },
      ],
    });

  useEffect(() => {
    getSearchConfig()
      .then((c) => setHasKey(Boolean(c.tavilyKey)))
      .catch((e) => toast.error(String(e)));
    if (mode !== 'expo') {
      listDataRoots()
        .then(setDataRoots)
        .catch((e) => toast.error(String(e)));
    }
    void refreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveKey = async () => {
    if (!tavilyKey.trim()) return;
    try {
      await saveSearchKey(tavilyKey.trim());
      setHasKey(true);
      setTavilyKey('');
      toast.success(t('settings.keySaved'));
    } catch (e) {
      toast.error(String(e));
    }
  };

  const removeKey = async () => {
    try {
      await clearSearchKey();
      setHasKey(false);
      setTavilyKey('');
      toast.success(t('settings.keyCleared'));
    } catch (e) {
      toast.error(String(e));
    }
  };

  const addRoot = async () => {
    if (!rootInput.trim()) return;
    try {
      setDataRoots(await addDataRoot(rootInput.trim()));
      setRootInput('');
      toast.success(t('settings.rootAdded'));
    } catch (e) {
      toast.error(String(e));
    }
  };

  const removeRoot = async (p: string) => {
    try {
      await removeDataRoot(p);
      setDataRoots((rs) => rs.filter((r) => r !== p));
    } catch (e) {
      toast.error(String(e));
    }
  };

  /*
   * 展览模式的登录门：设置页承载的是本会话的偏好（内存态），须先登录才开放。
   * 正常模式无门——单用户自用，机器侧文件就是自己的。
   */
  return (
    <div className="pb-10">
      <PageHeader
        title={t('settings.title')}
        desc={
          mode === 'expo'
            ? t('settings.descExpo')
            : t('settings.descNormal')
        }
        extra={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              reset();
              toast.success(t('settings.resetDone'));
            }}
          >
            <Undo2 /> {t('settings.resetDefaults')}
          </Button>
        }
      />

      <Column>
        <Group icon={<Bot size={13} />} title={t('settings.ai')} desc={t('settings.aiDesc')}>
          <Row
            label={t('settings.aiConfirm')}
            hint={t('settings.aiConfirmHint')}
          >
            <Switch
              checked={settings.aiConfirmBeforeApply}
              onCheckedChange={(v) => {
                update('aiConfirmBeforeApply', v);
                if (!v) toast.warning(t('settings.aiConfirmOffToast'));
              }}
            />
          </Row>
        </Group>

        {/*
         * System 提示词库。对话页两个形态各绑一条：普通对话（测训练效果）与
         * 「研究」胶囊（Research 协助）。预设两条，可编辑可新增。
         */}
        <Group
          icon={<Bot size={13} />}
          title={t('settings.prompts')}
          desc={t('settings.promptsDesc')}
        >
          <Row
            label={t('settings.basePrompt')}
            hint={t('settings.basePromptHint')}
          >
            <SelectInput
              className="w-44"
              value={sysPrompts.baseId}
              onChange={(v) => persistPrompts({ ...sysPrompts, baseId: v })}
              options={sysPrompts.prompts.map((p) => ({ value: p.id, label: p.nameKey ? t(p.nameKey) : p.name }))}
            />
          </Row>
          <Row
            label={t('settings.researchPrompt')}
            hint={t('settings.researchPromptHint')}
          >
            <SelectInput
              className="w-44"
              value={sysPrompts.researchId}
              onChange={(v) => persistPrompts({ ...sysPrompts, researchId: v })}
              options={sysPrompts.prompts.map((p) => ({ value: p.id, label: p.nameKey ? t(p.nameKey) : p.name }))}
            />
          </Row>
          {sysPrompts.prompts.map((p) => (
            <div key={p.id} className="border-border/60 border-b px-0.5 py-3.5">
              <div className="flex items-center gap-2">
                <Input
                  value={p.name}
                  onChange={(e) => updatePrompt(p.id, { name: e.target.value })}
                  placeholder={t('settings.promptNamePlaceholder')}
                  className="h-8 w-44 text-[13px]"
                />
                <span className="text-muted-foreground text-[11px]">
                  {p.id === sysPrompts.baseId && t('settings.promptBaseTag')}
                  {p.id === sysPrompts.baseId && p.id === sysPrompts.researchId && ' · '}
                  {p.id === sysPrompts.researchId && t('settings.promptResearchTag')}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ms-auto"
                  onClick={() => removePrompt(p.id)}
                >
                  <Trash2 /> {t('common.delete')}
                </Button>
              </div>
              <Textarea
                value={p.text}
                onChange={(e) => updatePrompt(p.id, { text: e.target.value })}
                placeholder={t('settings.promptTextPlaceholder')}
                spellCheck={false}
                className="mt-2 font-mono text-xs leading-5"
                rows={p.text.length > 400 ? 8 : 3}
              />
            </div>
          ))}
          <div className="border-border/60 flex items-center gap-2 border-b px-0.5 py-3.5">
            <Button size="sm" variant="outline" onClick={addPrompt}>
              <Plus /> {t('settings.addPrompt')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                persistPrompts(PRESET_SYSTEM_PROMPTS);
                toast.success(t('settings.promptsRestored'));
              }}
            >
              <Undo2 /> {t('settings.restorePrompts')}
            </Button>
          </div>
        </Group>

        {/*
         * 联网搜索组。key 存在运行机器（与模型配置同一铁律，见上面 state 注释），
         * 所以这一组不进 SettingsContext 的 localStorage——「恢复默认」也不会动它。
         * 展览模式整组隐藏：机器侧 key 是共享面且写入已被服务端 403。
         */}
        {mode !== 'expo' && (
          <Group icon={<Globe size={13} />} title={t('settings.search')} desc={t('settings.searchDesc')}>
          <Row
            label={t('settings.tavilyKey')}
            hint={
              hasKey
                ? t('settings.tavilyKeyHintOn')
                : t('settings.tavilyKeyHintOff')
            }
          >
            <div className="flex items-center gap-2">
              <Input
                type="password"
                value={tavilyKey}
                onChange={(e) => setTavilyKey(e.target.value)}
                placeholder={hasKey ? t('settings.tavilyPlaceholderOn') : t('settings.tavilyPlaceholderOff')}
                className="w-52"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void saveKey();
                  }
                }}
              />
              <Button size="sm" disabled={!tavilyKey.trim()} onClick={() => void saveKey()}>
                {t('common.save')}
              </Button>
              {hasKey && (
                <Button size="sm" variant="ghost" onClick={() => void removeKey()}>
                  {t('common.clear')}
                </Button>
              )}
            </div>
          </Row>
          </Group>
        )}

        {mode !== 'expo' && (
          <Group
            icon={<FolderInput size={13} />}
            title={t('settings.dataRoots')}
            desc={t('settings.dataRootsDesc')}
          >
            <Row
              label={t('settings.addDataRoot')}
              hint={
                dataRoots.length
                  ? t('settings.dataRootHintHas')
                  : t('settings.dataRootHintEmpty')
              }
            >
              <div className="flex items-center gap-2">
                <Input
                  value={rootInput}
                  onChange={(e) => setRootInput(e.target.value)}
                  placeholder="/data/my-business"
                  spellCheck={false}
                  className="w-64"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void addRoot();
                    }
                  }}
                />
                <Button size="sm" disabled={!rootInput.trim()} onClick={() => void addRoot()}>
                  {t('settings.register')}
                </Button>
              </div>
            </Row>
            {dataRoots.map((p) => (
              <Row key={p} label={p} hint={t('settings.dataRootHint')}>
                <Button size="sm" variant="ghost" onClick={() => void removeRoot(p)}>
                  <Trash2 /> {t('settings.remove')}
                </Button>
              </Row>
            ))}
          </Group>
        )}

        {/*
         * 运行环境：任务执行器 spawn 的 python。改成设置项的原因：容器里 PATH
         * 前排的解释器未必装了 ray/vllm/twinkle，换环境不该改代码。优先级
         * SWIFT_PYTHON 环境变量 > 这里的值 > 服务端内置默认；每次 spawn 现读。
         */}
        <Group icon={<Terminal size={13} />} title={t('settings.runtime')} desc={t('settings.runtimeDesc')}>
          {/*
           * hub 来源：任务子进程的模型/数据集下载与技能清单归属 hub（ModelScope
           * 默认 / HuggingFace）。spawn 时现读生效，无需重启；启动时设了
           * TRAINBENCH_HUB 则锁定展示——env 优先，设置只对无 env 的自用场景生效。
           */}
          <Row
            label={t('settings.hub')}
            hint={hubEnv.locked ? t('settings.hubHintLocked') : t('settings.hubHint')}
          >
            <Switch
              checked={hubEnv.locked ? hubEnv.hub === 'hf' : settings.hub === 'hf'}
              disabled={hubEnv.locked}
              onCheckedChange={(v) => update('hub', v ? 'hf' : 'ms')}
            />
          </Row>
          <Row
            label={t('settings.python')}
            hint={
              settings.pythonPath
                ? t('settings.pythonHintSet')
                : t('settings.pythonHintEmpty')
            }
          >
            <Input
              value={settings.pythonPath ?? ''}
              onChange={(e) => update('pythonPath', e.target.value.trim() || null)}
              placeholder="/usr/local/bin/python"
              spellCheck={false}
              className="w-64"
            />
          </Row>
          {/*
           * twinkle-server 端点：remote 训练（--mode remote）的全局默认。任务级
           * server_base_url/server_api_key 参数优先、这里次之；留空按 hub 自动
           * 缺省（ms→modelscope.cn/twinkle、hf→modelscope.ai/twinkle）。每次
           * spawn 现读，改完即生效。url 填网关根（/api/v1 前缀自动补）。
           */}
          <Row label={t('settings.serverUrl')} hint={t('settings.serverUrlHint')}>
            <Input
              value={settings.serverBaseUrl ?? ''}
              onChange={(e) => update('serverBaseUrl', e.target.value.trim() || null)}
              placeholder="http://127.0.0.1:8300"
              spellCheck={false}
              className="w-64"
            />
          </Row>
          <Row label={t('settings.serverApiKey')} hint={t('settings.serverApiKeyHint')}>
            <Input
              value={settings.serverApiKey ?? ''}
              onChange={(e) => update('serverApiKey', e.target.value.trim() || null)}
              placeholder={t('settings.serverApiKeyOptional')}
              spellCheck={false}
              type="password"
              className="w-64"
            />
          </Row>
        </Group>

        {/*
         * ModelScope 访问令牌（PAT）：research 对话的默认模型与 Tinker 服务的
         * 鉴权凭据。展览模式只留本浏览器会话内存（关页即失）；本地模式存本机
         * 设置文件。不填不影响其他能力——本地部署、自配 key 的模型照常可用。
         */}
        <Group id="ms-token" icon={<KeyRound size={13} />} title={t('settings.msToken')}>
          <Row label={t('settings.msToken')} hint={t('settings.msTokenHint')}>
            <Input
              value={settings.msToken}
              onChange={(e) => update('msToken', e.target.value.trim())}
              placeholder="ms-…"
              spellCheck={false}
              type="password"
              className="w-64"
            />
          </Row>
        </Group>

        {/*
         * HuggingFace 访问令牌：hub=hf 时下载 gated/私有模型的凭据（HF_TOKEN）。
         * 与 MS Token 相互独立——那个管 research 对话/Tinker 的推理 API，这个
         * 管下载通道；留空时回落 shell 里 export 的标准 HF_TOKEN。
         */}
        <Group id="hf-token" icon={<KeyRound size={13} />} title={t('settings.hfToken')}>
          <Row label={t('settings.hfToken')} hint={t('settings.hfTokenHint')}>
            <Input
              value={settings.hfToken}
              onChange={(e) => update('hfToken', e.target.value.trim())}
              placeholder="hf_…"
              spellCheck={false}
              type="password"
              className="w-64"
            />
          </Row>
        </Group>

        {/*
         * 模型配置：手动登记的 OpenAI 兼容连接（对话页下拉的另一半来源）。
         * 部署页起的本地服务由部署页自己登记/摘除，不在此展示；条目可能多，
         * 分组可折叠。展览模式机器侧只读（写入已被服务端 403）。
         */}
        <Group
          icon={<Bot size={13} />}
          title={t('md.title')}
          desc={mode === 'expo' ? t('md.descExpo') : t('md.descNormal')}
          collapsible
          extra={t('settings.modelsCount', { n: manualModels.length })}
        >
          {mode !== 'expo' && (
            <div className="border-border/60 flex items-center border-b px-0.5 py-3.5">
              <Button size="sm" variant="outline" onClick={() => setDraft({ ...EMPTY_DRAFT })}>
                <Plus /> {t('md.add')}
              </Button>
            </div>
          )}
          {draft && (
            <div className="border-border/60 border-b px-0.5 py-3.5">
              <div className="border-border bg-card flex flex-col gap-4 rounded-xl border p-4">
                <div className="text-foreground text-sm font-medium">
                  {draft.editing ? t('common.editing', { id: draft.id }) : t('md.add')}
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <Field
                    label={t('common.name')}
                    hint={t('md.nameHint')}
                    value={draft.id}
                    disabled={draft.editing}
                    onChange={(v) => setDraft({ ...draft, id: v })}
                  />
                  <Field
                    label={t('dp.servedName')}
                    hint={t('md.modelHint')}
                    value={draft.model}
                    onChange={(v) => setDraft({ ...draft, model: v })}
                  />
                  <Field
                    label="Base URL"
                    hint={t('md.baseUrlHint')}
                    value={draft.baseUrl}
                    onChange={(v) => setDraft({ ...draft, baseUrl: v })}
                  />
                  <Field
                    label="API Key"
                    hint={t('md.keyHint')}
                    value={draft.apiKey ?? ''}
                    password
                    onChange={(v) => setDraft({ ...draft, apiKey: v })}
                  />
                  <Field
                    label={t('common.note')}
                    hint={t('md.noteHint')}
                    value={draft.note ?? ''}
                    onChange={(v) => setDraft({ ...draft, note: v })}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                    {t('common.cancel')}
                  </Button>
                  <Button size="sm" onClick={() => void submitModel()}>
                    {t('common.save')}
                  </Button>
                </div>
              </div>
            </div>
          )}
          {manualModels.length === 0 && !draft && (
            <div className="text-muted-foreground rounded-xl border border-dashed p-8 text-center text-sm">
              {t('md.empty')}
            </div>
          )}
          {manualModels.map((m) => (
            <div key={m.id} className="border-border/60 flex items-center gap-3 border-b px-0.5 py-3.5">
              <span className="bg-primary/10 text-primary flex size-8 flex-none items-center justify-center rounded-lg">
                <Bot size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-foreground flex items-baseline gap-2 truncate text-sm font-medium">
                  {m.id}
                  <span className="text-muted-foreground truncate font-normal">{m.model}</span>
                </div>
                <div className="text-muted-foreground mt-0.5 truncate text-xs">
                  {m.baseUrl}
                  {m.note ? ` · ${m.note}` : ''}
                </div>
              </div>
              {/* 展览模式机器配置只读：编辑/删除不开放（服务端同样 403 双保险） */}
              {mode !== 'expo' && (
                <div className="flex flex-none gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    onClick={() => setDraft({ ...m, editing: true })}
                  >
                    <Pencil size={14} />
                  </Button>
                  {/* window.confirm 在预览 iframe 里被沙箱禁掉（不弹窗恒 false），确认用 AlertDialog */}
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive size-8"
                        aria-label={t('common.delete')}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t('md.delTitle', { id: m.id })}</AlertDialogTitle>
                        <AlertDialogDescription>{t('md.delDesc')}</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => {
                            void deleteModel(m.id)
                              .then(refreshModels)
                              .then(() => toast.success(t('common.deleted', { name: m.id })))
                              .catch((e) => toast.error(String(e)));
                          }}
                        >
                          {t('common.delete')}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
            </div>
          ))}
        </Group>

        {/*
         * 对话默认参数：新建会话的滑杆初始值。会话内手调不受影响，只影响
         * 下一次打开对话页时的起点。
         */}
        <Group icon={<SlidersHorizontal size={13} />} title={t('settings.chatDefaults')} desc={t('settings.chatDefaultsDesc')}>
          <Row label={t('settings.temperature')} hint={t('settings.temperatureHint')}>
            <NumberInput
              value={settings.chatDefaults.temperature}
              onChange={(n) => update('chatDefaults', { ...settings.chatDefaults, temperature: n ?? 0.7 })}
            />
          </Row>
          <Row label={t('settings.topP')} hint={t('settings.topPHint')}>
            <NumberInput
              value={settings.chatDefaults.topP}
              onChange={(n) => update('chatDefaults', { ...settings.chatDefaults, topP: n ?? 0.8 })}
            />
          </Row>
          <Row label={t('settings.maxTokens')} hint={t('settings.maxTokensHint')}>
            <NumberInput
              value={settings.chatDefaults.maxTokens}
              onChange={(n) => update('chatDefaults', { ...settings.chatDefaults, maxTokens: n ?? 8192 })}
            />
          </Row>
          <Row label={t('settings.thinking')} hint={t('settings.thinkingHint')}>
            <SegmentedControl
              value={settings.chatDefaults.thinking}
              onChange={(v) =>
                update('chatDefaults', { ...settings.chatDefaults, thinking: v as ChatDefaults['thinking'] })
              }
              options={[
                { value: 'off', label: t('settings.thinkingOff') },
                { value: 'mid', label: t('settings.thinkingMid') },
                { value: 'high', label: t('settings.thinkingHigh') },
              ]}
            />
          </Row>
        </Group>

        <Group icon={<Lightbulb size={13} />} title={t('settings.tips')} desc={t('settings.tipsDesc')}>
          <Row
            label={t('settings.tipsBar')}
            hint={
              tipsDismissed && settings.tipsEnabled
                ? t('settings.tipsDismissed')
                : t('settings.tipsPool', { visible: TIPS.length })
            }
          >
            <Switch
              checked={settings.tipsEnabled}
              onCheckedChange={(v) => update('tipsEnabled', v)}
            />
          </Row>
        </Group>

        {/* 外观：语言与主题（与侧栏/标题栏的切换器同源） */}
        <Group icon={<Palette size={13} />} title={t('settings.appearance')} desc={t('settings.appearanceDesc')}>
          <Row label={t('settings.language')} hint={t('settings.languageHint')}>
            <SelectInput
              className="w-44"
              value={locale}
              onChange={(v) => setLocale(v as typeof locale)}
              options={LOCALES.map((l) => ({ value: l.value, label: l.label }))}
            />
          </Row>
          <Row label={t('settings.theme')}>
            <SegmentedControl
              value={settings.theme}
              onChange={(v) => update('theme', v as typeof settings.theme)}
              options={[
                { value: 'light', label: t('theme.light') },
                { value: 'dark', label: t('theme.dark') },
                { value: 'system', label: t('theme.system') },
              ]}
            />
          </Row>
          <ColorSchemeEditor mode="light" />
          <ColorSchemeEditor mode="dark" />
        </Group>
      </Column>
    </div>
  );
}

/**
 * 一组设置。标题 + 说明 + 若干行。id 供页内锚点直达（侧栏 MS Token 入口）。
 * collapsible：标题行可点折叠内容——条目可能多的分组（模型配置）免得把页面拉长；
 * extra：标题行右侧的小插槽（如条目计数），通常配合 collapsible 用。
 */
function Group({
  icon,
  title,
  desc,
  id,
  children,
  collapsible,
  extra,
}: {
  icon?: ReactNode;
  title: string;
  desc?: string;
  id?: string;
  children: ReactNode;
  collapsible?: boolean;
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const head = (
    <>
      {icon && <span className="text-muted-foreground">{icon}</span>}
      <h3 className="text-foreground text-base font-semibold">{title}</h3>
      {extra && <span className="text-muted-foreground ms-auto text-xs">{extra}</span>}
    </>
  );
  return (
    <section id={id} className="mb-8 scroll-mt-4 rounded-md">
      {collapsible ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mb-1.5 flex w-full cursor-pointer items-center gap-[7px] text-left"
        >
          <ChevronDown
            size={14}
            className={cn('text-muted-foreground transition-transform', !open && '-rotate-90')}
          />
          {head}
        </button>
      ) : (
        <div className="mb-1.5 flex items-center gap-[7px]">{head}</div>
      )}
      {(!collapsible || open) && (
        <>
          {desc && <div className="text-muted-foreground mb-4 text-[12.5px]">{desc}</div>}
          <div className="border-border/60 border-t">{children}</div>
        </>
      )}
    </section>
  );
}

/**
 * 一行设置。左边名字 + 一句说明，右边控件。
 * 说明这一行是有意留出的：这些开关里有几个（尤其 AI 确认）关掉是有代价的，
 * 代价必须写在旁边，而不是等出了事再解释。
 */
function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="border-border/60 flex items-center gap-5 border-b px-0.5 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-foreground text-[13.5px]">{label}</div>
        {hint && (
          <div className="text-muted-foreground mt-0.5 text-xs leading-[17px]">{hint}</div>
        )}
      </div>
      <div className="flex-none">{children}</div>
    </div>
  );
}

/** 表单里的一格：label + 说明 + 输入框，纵向紧凑排（模型配置表单用） */
function Field({
  label,
  hint,
  value,
  onChange,
  disabled,
  password,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  password?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-foreground text-[13px] font-medium">{label}</span>
      <Input
        value={value}
        disabled={disabled}
        type={password ? 'password' : 'text'}
        onChange={(e) => onChange(e.target.value)}
        placeholder={hint}
        className="h-8 text-[13px]"
      />
      <span className="text-muted-foreground text-xs">{hint}</span>
    </label>
  );
}
