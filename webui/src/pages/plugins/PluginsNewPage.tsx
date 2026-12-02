import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import { Field, FieldStack } from '@/components/FormField';
import { TagInput } from '@/components/SearchSelect';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/theme/modules';
import { listPlugins, savePlugin } from '@/api/plugins';
import { useT } from '@/i18n';
import { useSettings } from '@/settings/SettingsContext';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * 类型标签候选：swift 插件扩展点的常用 kind——PluginRegistry 内置 kind（reward/prm/
 * tool/sampler/loss/callback/param_groups/harness）+ 函数型注册器（model/dataset/
 * template）。非穷尽：机制可扩展，第三方还能 register_kind 自建全新 kind。
 * 本页标签仅能从这份清单选（TagInput allowCustom=false）；要标注别的 kind 需扩清单。
 */
const TAG_OPTIONS = [
  { value: 'model' },
  { value: 'dataset' },
  { value: 'template' },
  { value: 'reward' },
  { value: 'prm' },
  { value: 'tool' },
  { value: 'sampler' },
  { value: 'loss' },
  { value: 'callback' },
  { value: 'param_groups' },
  { value: 'harness' },
];

/**
 * 插件登记页，新增（/plugins/new）与编辑（/plugins/:id/edit）共用同一组件，
 * 与脚本模块的 NewPage 同壳（ConfigFormShell：返回键/页头/宽列全自动）。
 *
 * id 是主键：编辑态只读（改名等于新增一份登记）；保存成功回列表。
 * 展览模式下保存是写接口（服务端 403），保存按钮置灰悬停说明。
 */
export function PluginsNewPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const { mode } = useSettings();
  const { id: editId } = useParams();
  const [id, setId] = useState('');
  const [source, setSource] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  /* 编辑态：加载登记条目回填；找不到（已删/改过名）就回列表 */
  useEffect(() => {
    if (!editId) return;
    listPlugins()
      .then((list) => {
        const p = list.find((x) => x.id === editId);
        if (!p) {
          toast.error(t('pg.gone', { id: editId }));
          navigate('/plugins');
          return;
        }
        setId(p.id);
        setSource(p.source);
        setTags(p.tags);
        setNote(p.note ?? '');
      })
      .catch((e) => {
        toast.error(String(e));
        navigate('/plugins');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  const submit = async () => {
    if (!source.trim()) {
      toast.error(t('pg.errSource'));
      return;
    }
    setSaving(true);
    try {
      await savePlugin({
        ...(id.trim() ? { id: id.trim() } : {}),
        source: source.trim(),
        tags,
        note,
      });
      toast.success(t('common.saved', { name: id.trim() || source.trim() }));
      navigate('/plugins');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  /* 这条登记最终怎么进任务命令行——登记页的「将要执行」 */
  const preview = useMemo(
    () => (source.trim() ? `--external_plugins ${source.trim()}` : t('pg.previewHint')),
    [source, t],
  );

  return (
    <ConfigFormShell
      module={MODULES.plugins}
      title={editId ? t('common.editing', { id: editId }) : t('pg.add')}
      desc={t('pg.desc')}
      preview={preview}
      /* 插件登记没有 AI 助手工具面：空数组是显式表态（壳约定） */
      fields={[]}
      onSubmit={() => void submit()}
      actions={
        /* 展览模式保存置灰：登记写运行机器共享面，服务端已 403；直连
         * /plugins/new 的 URL 也要拦住（列表页入口置灰是第一道）。 */
        mode === 'expo' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex cursor-not-allowed">
                <Button disabled>{t('common.save')}</Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{t('pg.expoDisabled')}</TooltipContent>
          </Tooltip>
        ) : (
          <Button onClick={() => void submit()} disabled={saving || (!!editId && !source)}>
            {t('common.save')}
          </Button>
        )
      }
      sections={[
        {
          title: t('pg.secSource'),
          content: (
            <FieldStack>
              <Field label={t('common.name')} hint={t('pg.nameHint')}>
                <Input
                  value={id}
                  disabled={!!editId}
                  placeholder={t('pg.namePh')}
                  onChange={(e) => setId(e.target.value)}
                  className="h-8 text-[13px]"
                />
              </Field>
              <Field
                label={t('pg.sourceLabel')}
                hint={t('pg.sourceHint')}
              >
                <Input
                  value={source}
                  placeholder={t('pg.sourcePh')}
                  onChange={(e) => setSource(e.target.value)}
                  className="h-8 font-mono text-[13px]"
                />
              </Field>
              <Field label={t('pg.tagsLabel')} hint={t('pg.tagsHint')}>
                <TagInput
                  values={tags}
                  onChange={setTags}
                  options={TAG_OPTIONS}
                  placeholder={t('pg.tagsPh')}
                  allowCustom={false}
                  filterMode="prefix"
                  emptyHint={t('select.pick')}
                />
              </Field>
              <Field label={t('common.note')}>
                <Input
                  value={note}
                  placeholder={t('pg.notePh')}
                  onChange={(e) => setNote(e.target.value)}
                  className="h-8 text-[13px]"
                />
              </Field>
            </FieldStack>
          ),
        },
      ]}
    />
  );
}
