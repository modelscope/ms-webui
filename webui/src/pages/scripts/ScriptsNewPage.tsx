import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Play } from 'lucide-react';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import type { ConfigField } from '@/components/PageAssistant';
import { Field, FieldStack } from '@/components/FormField';
import { TagInput, SearchSelect } from '@/components/SearchSelect';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/theme/modules';
import { listScriptCandidates, listScripts, startScript } from '@/api/scripts';
import { pushRecent } from '@/store/recent';
import { useT } from '@/i18n';

/**
 * 新建脚本任务：填工作空间内的脚本路径（文件或多文件目录，目录按约定文件名
 * 找入口：python 系 main.py / run.py / __main__.py 优先，shell/node 系
 * main.sh / run.sh / main.js / index.js 次之）。执行是后台任务：语言不限
 * （解释器按后缀分派），不限时长，日志实时可看，随时停。写新脚本走对话里的
 * agent（write_file 落工作空间后这里重跑）——贴代码/上传入口已下线。
 */
export function ScriptsNewPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  /* 模板克隆入口：列表/详情「以此为模板新建」带 ?from=<任务 id> 回填 */
  const from = searchParams.get('from');
  const [script, setScript] = useState('');
  const [args, setArgs] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /* 路径框下拉候选：工作空间里的脚本文件（常见脚本后缀，语言不限）。加载失败留空，手填不受影响 */
  const [candidates, setCandidates] = useState<string[]>([]);

  useEffect(() => {
    listScriptCandidates()
      .then(setCandidates)
      .catch(() => {
        /* 候选是捷径不是白名单：拉不到就纯手填 */
      });
  }, []);

  useEffect(() => {
    if (!from) return;
    listScripts()
      .then((tasks) => {
        const t = tasks.find((x) => x.id === from);
        if (!t) return; /* 内存任务表重启即清：静默退化为普通新建 */
        setScript(t.script);
        setArgs([...t.args]);
      })
      .catch(() => {
        /* 后端暂不可达：保持空表单 */
      });
  }, [from]);

  /* 命令预览的解释器分派：与服务端 scriptCommand 同一规则（python 走 -u 无缓冲） */
  const commandFor = (p: string) => {
    const dot = p.lastIndexOf('.');
    const ext = dot > p.lastIndexOf('/') ? p.slice(dot).toLowerCase() : '';
    const tail = args.length ? ` ${args.join(' ')}` : '';
    if (ext === '.sh' || ext === '.bash') return `bash ${p}${tail}`;
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return `node ${p}${tail}`;
    if (ext !== '.py') return `${p}${tail}`;
    return `python -u ${p}${tail}`;
  };

  const preview = useMemo(
    () => (script.trim() ? commandFor(script.trim()) : t('sc.cmdHint')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [script, args],
  );

  const submit = async () => {
    if (!script.trim()) {
      toast.error(t('sc.errPath'));
      return;
    }
    const scriptPath = script.trim();
    setSubmitting(true);
    try {
      /* 显示名随任务落盘（此前只进本地最近访问，列表一直拿不到） */
      const id = await startScript(
        scriptPath,
        args.length ? args : undefined,
        undefined,
        undefined,
        name.trim() || undefined,
      );
      pushRecent({
        id: `scripts:${id}`,
        label: name.trim() || t('sc.taskLabel', { path: scriptPath }),
        path: `/scripts/${id}/log`,
      });
      toast.success(t('sc.started'));
      navigate('/scripts');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const fields: ConfigField[] = [
    { key: 'script', label: t('sc.script'), value: script, apply: setScript },
    { key: 'args', label: t('sc.args'), value: args.join(' '), apply: (v) => setArgs(v.split(/[\s,]+/).filter(Boolean)) },
  ];

  return (
    <ConfigFormShell
      module={MODULES.scripts}
      title={t('sc.newScript')}
      desc={t('sc.desc')}
      preview={preview}
      fields={fields}
      onSubmit={() => void submit()}
      actions={
        <Button onClick={() => void submit()} disabled={submitting}>
          <Play /> {submitting ? t('tn.launching') : t('sc.launchBtn')}
        </Button>
      }
      sections={[
        {
          title: t('sc.secSource'),
          content: (
            <FieldStack>
              <Field label={t('sc.pathLabel')} hint={t('sc.pathHint')}>
                <SearchSelect
                  value={script}
                  onChange={setScript}
                  options={candidates.map((s) => ({ value: s, label: s.split('/').pop() }))}
                  placeholder={t('sc.pathPh')}
                />
              </Field>
            </FieldStack>
          ),
        },
        {
          title: t('sc.secRun'),
          content: (
            <FieldStack>
              <Field label={t('sc.args')} hint={t('sc.argsHint')}>
                <TagInput values={args} onChange={setArgs} options={[]} placeholder="--data a.jsonl --limit 100" />
              </Field>
              <Field label={t('sc.nameLabel')} hint={t('sc.nameHint')}>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('sc.namePh')}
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
