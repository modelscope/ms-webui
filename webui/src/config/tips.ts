// Copyright (c) ModelScope Contributors. All rights reserved.

/** Rotating tips at the bottom. This file is the only place to maintain them: one-liners about models and training (no deep-dive topics). Each tip is distilled from one ms-swift docs page; doc(...) builds the zh/en URLs (modelscope.github.io/ms-swift-space, under the docs site's stable version alias so a version rename breaks none of them) and the bottom bar renders them as clickable links in a new tab (enUrl for en). Adding a tip = one sentence supported by the docs + source page + en text; entries without a page leave url empty. State only facts the docs support, numbers verbatim. */

export interface Tip {
  text: string;
  /** English text; default = untranslated, en falls back to text */
  en?: string;
  /** Source page URL; default = no page, plain text only */
  url?: string;
  /** English page URL; default = en falls back to url */
  enUrl?: string;
}

const SITE = 'https://modelscope.github.io/ms-swift-space';

/** Docs pages (/zh and /en), path relative to docs/latest. hash / enHash are the section anchors of each page (ids differ after title translation; verify against the built page), optional. */
function doc(path: string, hash = '', enHash = hash): Pick<Tip, 'url' | 'enUrl'> {
  return {
    url: `${SITE}/zh/docs/latest/${path}/${hash}`,
    enUrl: `${SITE}/en/docs/latest/${path}/${enHash}`,
  };
}

/** TrainBench's own pages (not under the docs route) */
function webui(path: string): Pick<Tip, 'url' | 'enUrl'> {
  return { url: `${SITE}/zh/webui/${path}/`, enUrl: `${SITE}/en/webui/${path}/` };
}

export const TIPS: Tip[] = [
  /* ---- Mindset ---- */
  {
    text: '炼丹需要有耐心，这次不行还有下次。',
    en: 'Model training takes patience; there is always a next run.',
  },
  {
    text: '一次只改一个变量。同时动学习率和 batch size，你不会知道是哪个起了作用。',
    en: 'Change one variable at a time. Move the learning rate and batch size together and you will never know which one did it.',
  },
  {
    text: '先用最小的模型把流程跑通，再换大的——调试 0.5B 比调试 72B 便宜一百倍。',
    en: 'Get the pipeline working on the smallest model first — debugging a 0.5B is a hundred times cheaper than a 72B.',
  },
  {
    text: '训练曲线好看不等于模型好用，记得留一批你自己看得懂的样本做人工抽查。',
    en: 'A pretty training curve does not mean a useful model; keep a batch of samples you can read yourself for manual spot checks.',
    ...doc('algorithms/offline-distillation', '#-评估', '#-evaluation'),
  },
  {
    text: '评测集一旦被你反复看过很多次，它就慢慢变成训练集了。',
    en: 'Once you have stared at an eval set too many times, it slowly becomes a training set.',
  },

  /* ---- Data & templates ---- */
  {
    text: 'loss 降不下去，先别急着换模型，去看看数据里有没有把答案抄在 prompt 里。',
    en: 'Before swapping models when loss stalls, check whether the data copied the answers into the prompt.',
  },
  {
    text: '数据里混进 10% 的脏样本，往往比少掉 50% 的干净样本更伤模型。',
    en: '10% dirty samples in the data often hurt more than losing 50% of the clean ones.',
  },
  {
    text: 'tokenizer 换了就等于换了语言，别把两个模型的分词器混着用。',
    en: 'A different tokenizer is a different language; never mix tokenizers across two models.',
  },
  {
    text: '数据集后面加 #600 就只采样 600 条，调试时很省事。',
    en: 'Append #600 to a dataset name to sample only 600 rows; handy while debugging.',
    ...doc('interfaces/custom-dataset', '#-直接传入数据', '#-pass-data-directly'),
  },
  {
    text: 'JSONL 每行是一个独立的 JSON 对象，外面不要再套一层数组。',
    en: 'In JSONL every line is one JSON object; do not wrap the whole file in an array.',
    ...doc('interfaces/custom-dataset', '#-直接传入数据', '#-pass-data-directly'),
  },
  {
    text: '数据里的角色名不用改成标准写法：human 会被认成 user，gpt、bot 会被认成 assistant。',
    en: 'Role names in data are mapped automatically: human becomes user, gpt and bot become assistant.',
    ...doc('interfaces/custom-dataset'),
  },
  {
    text: '想让某条回复不算 loss，在 assistant 消息上加 loss: false 就行，别去删消息。',
    en: 'To exclude a reply from the loss, add loss: false on that assistant message instead of deleting it.',
    ...doc('interfaces/custom-dataset'),
  },
  {
    text: '只思考的模型（QwQ、DeepSeek-R1）推理时一定会先加一个空的 think 块，--enable_thinking 管不了它。',
    en: 'Thinking-only models such as QwQ and DeepSeek-R1 always start with an empty think block; --enable_thinking cannot turn that off.',
    ...doc('interfaces/custom-dataset'),
  },
  {
    text: '多模态数据里，图片在 content 里的位置就是它插进对话的位置。',
    en: 'In multimodal data, where the image sits in content is where it lands in the conversation.',
    ...doc('interfaces/custom-dataset'),
  },
  {
    text: '本地 checkpoint 也要配和原模型一致的模板，不然 special token 对不上。',
    en: 'A local checkpoint still needs the original model\'s template, or the special tokens will not line up.',
    ...doc('interfaces/template', '#-选择模板', '#-select-a-template'),
  },
  {
    text: '多模态的 max_length 要按最终编码长度算（含图片 token），不能按可见字数估。',
    en: 'max_length for multimodal data must cover the final encoded length including image tokens; do not estimate it from visible text.',
    ...doc('interfaces/template', '#-长度和-batch', '#-length-and-batches'),
  },
  {
    text: '参考答案放在额外列（如 solution）给奖励函数读，不要拼进用户输入里。',
    en: 'Keep the reference answer in an extra column such as solution for the reward function; never paste it into the user input.',
    ...doc('interfaces/custom-dataset', '#-ppo--grpo', '#-ppo--grpo'),
  },
  {
    text: 'SFT 格式的数据可以直接当 RL 的 prompt 用，末尾的 assistant 回复会被自动去掉。',
    en: 'SFT-format data works as RL prompts as is; a trailing assistant reply is dropped automatically.',
    ...doc('interfaces/custom-dataset', '#-ppo--grpo', '#-ppo--grpo'),
  },

  /* ---- Parameters ---- */
  {
    text: '学习率是最值得先调的参数，比换模型架构划算得多。',
    en: 'The learning rate is the parameter worth tuning first — far more cost-effective than swapping architectures.',
  },
  {
    text: 'LoRA 的 rank 从 8 开始试通常就够了，翻到 64 很多时候只是让显存占用更好看。',
    en: 'LoRA rank 8 is usually enough to start; going to 64 often just makes the memory footprint look better.',
  },
  {
    text: 'warmup 不是玄学：训练最开始梯度方向最不可靠，先小步走稳一点。',
    en: 'Warmup is not superstition: gradient directions are least reliable at the very start, so take small steady steps first.',
  },
  {
    text: 'temperature 调到 0 不会让模型变聪明，只会让它变得更固执。',
    en: 'Temperature 0 does not make the model smarter; it only makes it more stubborn.',
  },
  {
    text: '梯度累积能换来更大的等效 batch，但换不来更快的训练——步数没少，只是合并了更新。',
    en: 'Gradient accumulation buys a larger effective batch, not faster training — the step count is unchanged, only the updates are merged.',
  },

  /* ---- GPU memory ---- */
  {
    text: '显存不够的处理顺序：先降 batch，再开梯度累积，再开 gradient checkpointing，最后才考虑换卡。',
    en: 'Out of memory? Lower the batch first, then gradient accumulation, then gradient checkpointing — only then consider more cards.',
  },
  {
    text: 'gradient checkpointing 是拿重算换显存：激活值不留着了，反向时再算一遍。',
    en: 'Gradient checkpointing trades recompute for memory: activations are not kept and get recomputed in the backward pass.',
  },
  {
    text: 'flash attention 省的主要是显存搬运，不是计算量——它把注意力分块算，不把整个矩阵落地。',
    en: 'Flash attention mainly saves memory traffic, not compute — it tiles the attention instead of materializing the whole matrix.',
  },
  {
    text: 'bf16 通常比 fp16 更值得选：指数位和 fp32 一样多，训练时不容易溢出。',
    en: 'bf16 is usually the safer pick: same number of exponent bits as fp32, far less likely to overflow in training.',
  },

  /* ---- Errors ---- */
  {
    text: 'loss 突然变成 NaN，先怀疑学习率，再怀疑数据里混进了空样本。',
    en: 'When loss suddenly goes NaN, suspect the learning rate first, then empty samples mixed into the data.',
  },
  {
    text: '断点续训前确认优化器状态也存下来了。只存了权重，等于回去重新 warmup 一遍。',
    en: 'Before resuming from a checkpoint, confirm the optimizer state was saved too. Weights alone mean redoing the warmup.',
    ...doc('interfaces/server-client'),
  },
  {
    text: '模型答得又长又客气，不代表它答对了——长度相关的奖励要格外小心。',
    en: 'A long, polite answer is not a correct one — be extra careful with length-correlated rewards.',
  },

  /* ---- Reinforcement learning ---- */
  {
    text: 'reward hacking 不是模型学坏了，是奖励函数写漏了。',
    en: 'Reward hacking is not the model turning evil; it is the reward function leaking.',
    ...doc('algorithms/online-rl'),
  },
  {
    text: 'GRPO 里如果一组采样全对或者全错，这组的优势会是 0——这一组等于白跑。',
    en: 'In GRPO, a group that is all right or all wrong gets zero advantage — the whole group ran for nothing.',
    ...doc('algorithms/online-rl', '#-变体', '#-variants'),
  },
  {
    text: '一组采样全对或全错时优势全是 0，光看零优势的比例看不出是收敛了还是全错了，要结合 reward。',
    en: 'All-right or all-wrong groups give zero advantage; the share of zero-advantage groups alone cannot tell convergence from failure, read it with reward.',
    ...doc('get-started/performance'),
  },
  {
    text: 'GRPO 去掉了价值模型：同一道题采样一组回答，拿组内平均当基线，几张卡就能跑 RL。',
    en: 'GRPO drops the value model: sample a group of answers per prompt and use the group mean as the baseline, so RL runs on a few GPUs.',
    ...doc('algorithms/online-rl', '#-背景', '#-background'),
  },
  {
    text: '严格 on-policy 时 clip_ratio 为 0、loss 接近 0 是正常现象；同一批数据多次更新或有延迟，ratio 才会偏离 1。',
    en: 'Strictly on-policy, clip_ratio of 0 and a loss near 0 are normal; the ratio only leaves 1 when a batch is reused or sampling lags.',
    ...doc('algorithms/online-rl', '#-grpo-原理', '#-the-grpo-principle'),
  },
  {
    text: 'GRPO 的 β 太大更新慢，太小模型会钻奖励函数的空子。',
    en: 'In GRPO a large β slows learning and a small β lets the model exploit holes in the reward.',
    ...doc('algorithms/online-rl', '#-grpo-原理', '#-the-grpo-principle'),
  },
  {
    text: '训练和采样放同一组卡（colocate）比分卡慢一倍：每步都要搬一次权重，还要让 vLLM 睡下去再叫醒。',
    en: 'Colocating trainer and sampler is twice as slow as separate GPUs: every step moves weights and wakes vLLM from sleep.',
    ...doc('algorithms/online-rl'),
  },
  {
    text: 'one_step_off 是提前一个 batch 采样，fully_async 是一直采样，版本差由 max_staleness 限制。',
    en: 'one_step_off samples one batch ahead; fully_async samples continuously and max_staleness caps the version gap.',
    ...doc('algorithms/online-rl'),
  },
  {
    text: '比步时要按 token 吞吐归一：两边生成长度不一样时，步时差里有一部分只是长度差。',
    en: 'Normalize step time by token throughput: when generation lengths differ, part of the step-time gap is just length.',
    ...doc('get-started/performance'),
  },
  {
    text: '多轮采样最容易出的 bug 不是模型不会用工具，而是轨迹和奖励对错了位——而且它不会报错。',
    en: 'The most common multi-turn bug is not tool misuse but trajectories and rewards misaligned by index — and it never errors.',
  },
  {
    text: '工具返回的观察不是模型写的，训练时这些位置的 label 要设成 -100，不然模型学着自己编工具结果。',
    en: 'Tool observations are not written by the model; set their labels to -100 in training or it learns to invent tool results.',
    ...doc('algorithms/agentic'),
  },
  {
    text: '只给"调用过工具"奖励，模型就会拼命调工具，调对调错不管。',
    en: 'Reward "a tool was called" and the model will call tools nonstop, right or wrong.',
    ...doc('algorithms/agentic'),
  },
  {
    text: '过滤轨迹的时候，记得优势要在过滤之前算好。先过滤再算，组内归一化的分母就变了。',
    en: 'When filtering trajectories, compute advantages before filtering. Filter first and the group-normalization denominator changes.',
  },
  {
    text: '参数量翻十倍，推理成本也跟着翻十倍，效果往往只涨一点。先把数据和 prompt 的潜力榨干。',
    en: 'Ten times the parameters means ten times the inference cost, often for a small gain. Squeeze the data and prompts dry first.',
  },

  /* ---- Distillation ---- */
  {
    text: '蒸馏先定 prompt 集合再选教师：只在 GSM8K 上生成的数据在 GSM8K 上管用，在 MMLU 上可能还不如原模型。',
    en: 'Choose the distillation prompt set before the teacher: data generated only on GSM8K helps on GSM8K and may fall below the base model on MMLU.',
    ...doc('algorithms/offline-distillation', '#-prompt-集合', '#-prompt-set'),
  },
  {
    text: '题目难度决定教师正确率：全是简单题，学生只学到顺顺利利的推理；全是难题，教师答错的那部分会混进训练集。',
    en: 'Difficulty sets teacher accuracy: all-easy prompts teach only smooth reasoning paths, all-hard ones let teacher errors into the training set.',
    ...doc('algorithms/offline-distillation', '#-prompt-集合', '#-prompt-set'),
  },
  {
    text: '温度 0.7 到 1.0，每道题让教师写 4 到 8 条再用验证器筛，就是拒绝采样。',
    en: 'Temperature 0.7–1.0, 4 to 8 samples per prompt from the teacher, then verifier filtering: that is rejection sampling.',
    ...doc('algorithms/offline-distillation'),
  },
  {
    text: '教师生成和学生推理的 system prompt、对话模板要一致，不然训练和推理的分布对不上。',
    en: 'Keep the system prompt and chat template identical between teacher generation and student inference, or the two distributions diverge.',
    ...doc('algorithms/offline-distillation'),
  },
  {
    text: '评估蒸馏别忘记看回答长度：学生学出来的回答长度会跟着教师走，推理成本也跟着涨。',
    en: 'Check answer length when evaluating distillation: the student picks up the teacher\'s answer length, and inference cost follows.',
    ...doc('algorithms/offline-distillation', '#-评估', '#-evaluation'),
  },
  {
    text: '蒸馏数据里的 solution 列只给验证器用，学生看不到；拼进 prompt 学生就会依赖这个"答案"。',
    en: 'The solution column is for the verifier only; the student never sees it. Paste it into the prompt and the student learns to lean on it.',
    ...doc('algorithms/offline-distillation'),
  },
  {
    text: '别拿 loss 比两次训练的好坏：终点 loss 差几个百分点，评测集上可能一点差别都没有。',
    en: 'Do not rank runs by loss: two runs a few percent apart in final loss may show no difference on the eval set.',
    ...doc('algorithms/offline-distillation', '#-评估', '#-evaluation'),
  },

  /* ---- Plugins ---- */
  {
    text: '调外部 API 的奖励写成 async，并设好超时和失败处理，一个不返回的评分请求会把整批 rollout 卡住。',
    en: 'Write external-API rewards as async with timeouts and failure handling; one hanging request stalls the whole rollout batch.',
    ...doc('interfaces/plugins', '#-自定义奖励', '#-custom-rewards'),
  },
  {
    text: '插件导入时会执行代码，只加载可信来源并固定版本；多机运行时每台机器都得能访问插件代码和依赖。',
    en: 'Importing a plugin runs code, so load trusted, pinned sources only; on multi-node runs every machine needs the plugin code and dependencies.',
    ...doc('interfaces/plugins'),
  },

  /* ---- Training services ---- */
  {
    text: 'swift deploy 是采样服务命令，twinkle-server 才是训练服务，两者不是一回事。',
    en: 'swift deploy starts a sampling service; twinkle-server is the training service. They are different things.',
    ...doc('get-started/quick-start', '#-部署训练服务', '#-deploying-the-training-service'),
  },
  {
    text: '训练服务上一个基座可以挂多个命名 LoRA，多个用户共享同一份基座权重，各自只带自己的 adapter。',
    en: 'On a training service many users share one base model, each training their own named LoRA adapter.',
    ...doc('interfaces/server-client'),
  },
  {
    text: '训练服务可以等第一个训练请求来了再加载模型，用完自动释放 GPU。',
    en: 'A training service can load the model on the first training request and release the GPUs when idle.',
    ...doc('interfaces/server-client'),
  },
  {
    text: '切到训练服务后有效 batch 会变：服务端会按 dp 对提交的 batch 分片，梯度累积步数得按实际分片重新算，不能照抄本机参数。',
    en: 'Switching to a training service changes the effective batch: the server shards the submitted batch by dp, so realign gradient accumulation instead of copying local values.',
    ...doc('interfaces/server-client', '#-用-ms-swift-命令行接入', '#-connect-with-the-ms-swift-command-line'),
  },
  {
    text: '改 CLI 的 --model 不会自动创建一个没部署的 GPU 模型；LoRA rank 也不能超过服务端的 max_r。',
    en: 'Changing --model on the CLI does not create an undeployed GPU model, and LoRA rank cannot exceed the server\'s max_r.',
    ...doc('interfaces/server-client', '#-用-ms-swift-命令行接入', '#-connect-with-the-ms-swift-command-line'),
  },
  {
    text: '服务端保存返回的 twinkle:// 是受管理的远端 checkpoint，不是你本地的文件路径。',
    en: 'A twinkle:// URI from save is a managed remote checkpoint, not a path on your machine.',
    ...doc('interfaces/server-client'),
  },

  /* ---- Hardware platforms ---- */
  {
    text: '昇腾上版本不配套，常见就是 import torch_npu 失败、NPU 设备看不见；修复时把 CANN、PyTorch、torch_npu 整套重装，别只升一个包。',
    en: 'On Ascend, mismatched versions often show up as a failing torch_npu import or invisible NPUs; fix by reinstalling CANN, PyTorch and torch_npu as a set.',
    ...doc('platforms/npu-support'),
  },
  {
    text: '昇腾分布式训练时 ASCEND_RT_VISIBLE_DEVICES 要与 NPROC_PER_NODE 一致，否则 rank 绑卡失败或 HCCL 报错。',
    en: 'On Ascend, ASCEND_RT_VISIBLE_DEVICES must match NPROC_PER_NODE or ranks fail to bind and HCCL errors out.',
    ...doc('platforms/npu-support'),
  },
  {
    text: 'MetaX 默认不允许多个进程共享一块 GPU，需要时设置 MACA_MPS_MODE=1。',
    en: 'MetaX does not let multiple processes share one GPU by default; set MACA_MPS_MODE=1 when you need it.',
    ...doc('platforms/metax-support'),
  },
  {
    text: '在镜像里用 pip 升级 ms-swift 加 --no-deps，否则会覆盖镜像内置的 PyTorch 等依赖。',
    en: 'Upgrade ms-swift with pip inside an image using --no-deps, or it overwrites the bundled PyTorch and other dependencies.',
    ...doc('platforms/metax-support'),
  },

  /* ---- TrainBench ---- */
  {
    text: '每个任务目录里都有一份 run.sh，关掉页面也能在命令行原样重放这次任务。',
    en: 'Every task directory holds a run.sh; you can replay the job from the shell after the page is closed.',
    ...webui('features'),
  },
  {
    text: '评测的 metric_kind 设为 custom 时，评分交回给 agent，由脚本页的判分脚本出分并写回迭代记录。',
    en: 'With metric_kind set to custom, scoring is handed back to the agent, whose script produces the score and writes it to the iteration record.',
    ...webui('features'),
  },

  /* ---- Engineering ---- */
  {
    text: 'checkpoint 的保存间隔，按"你能接受重跑多久"来定，不是按整数好看来定。',
    en: 'Set the checkpoint interval by how much rerun you can tolerate, not by what looks like a round number.',
  },
  {
    text: '跑长任务前先跑 10 步看看——大部分崩溃都发生在前 10 步。',
    en: 'Run 10 steps before committing to a long job — most crashes happen in the first 10.',
  },
];
