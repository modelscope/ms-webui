# Copyright (c) ModelScope Contributors. All rights reserved.
"""
name: error_driven
desc: failure-driven data augmentation - generate targeted training rows from eval failures (curriculum-style iteration)
usage: python error_driven.py --train-data <train jsonl> --failures <failure jsonl> --out <new version dir> [--strategy rewrite|paraphrase|scaffold] [--factor 2]
guards: eval-set isolation (inputs under --eval-root are rejected); output must be a fresh directory; row schema check + dedup
"""

import argparse
import json
import os
import sys


def fail(msg: str) -> None:
    print(f"[error_driven] REFUSED: {msg}", file=sys.stderr)
    sys.exit(2)


def guard_paths(paths: list, eval_root: str) -> None:
    """Reject inputs inside the frozen eval directory (realpath blocks symlink escapes)."""
    if not eval_root:
        return
    root = os.path.realpath(eval_root)
    for p in paths:
        if os.path.realpath(p).startswith(root + os.sep):
            fail(f"输入 {p} 落在评测集目录 {eval_root} 内——评测集冻结，生成组件不得读取")


def load_jsonl(path: str) -> list:
    rows = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def valid_row(row: dict) -> bool:
    """Row schema check: non-empty list of {role, content} messages."""
    msgs = row.get("messages")
    return (
        isinstance(msgs, list)
        and len(msgs) > 0
        and all(
            isinstance(m, dict) and m.get("role") in ("system", "user", "assistant") and isinstance(m.get("content"), str) and m["content"]
            for m in msgs
        )
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="error-driven data augmentation for autoresearch")
    ap.add_argument("--train-data", required=True, help="上一版训练数据 jsonl（messages 格式）")
    ap.add_argument("--failures", required=True, help="评测失败案例 jsonl（含问题与错误输出/期望答案）")
    ap.add_argument("--out", required=True, help="新版本数据目录（必须不存在——组件拒绝覆盖旧版本）")
    ap.add_argument("--strategy", default="rewrite", choices=["rewrite", "paraphrase", "scaffold"],
                    help="增强策略：rewrite=围绕失败案例改写生成；paraphrase=同义改写防过拟合；scaffold=给失败模式加示范轮")
    ap.add_argument("--factor", type=int, default=2, help="每个失败案例生成的近邻变体数")
    ap.add_argument("--eval-root", default="", help="冻结评测集目录（给了它，任何输入落在里面直接拒绝）")
    args = ap.parse_args()

    # Guard 1: output must be a fresh directory (never overwrite a version).
    if os.path.exists(args.out):
        fail(f"输出目录已存在: {args.out}（数据版本只增不改，换一个新的版本目录名）")

    # Guard 2: inputs must stay outside the frozen eval directory.
    guard_paths([args.train_data, args.failures], args.eval_root)
    train_rows = load_jsonl(args.train_data)
    failure_rows = load_jsonl(args.failures)

    out_rows = []
    seen_keys = set()
    for row in train_rows:
        key = json.dumps(row.get("messages"), ensure_ascii=False, sort_keys=True)
        if key not in seen_keys:
            seen_keys.add(key)
            out_rows.append(row)

    # Extension seam: this template only does deterministic structural augmentation.
    # For model-driven rewriting, subclass in a workspace copy and override
    # generate_variants(); keep the guards (guard_paths / valid_row / fresh-dir) intact.

    def failure_to_row(f: dict) -> dict:
        """Failure case -> training row; the expected answer becomes the assistant turn."""
        question = f.get("question") or f.get("query") or f.get("prompt") or ""
        expected = f.get("expected") or f.get("answer") or f.get("ground_truth") or ""
        if not question or not expected:
            return {}
        msgs = [{"role": "user", "content": str(question)}]
        if args.strategy == "scaffold":
            msgs.insert(0, {"role": "system", "content": "仔细分析问题后逐步作答。"})
        msgs.append({"role": "assistant", "content": str(expected)})
        return {"messages": msgs}

    def generate_variants(row: dict) -> list:
        """Deterministic placeholder: returns the row unchanged (extension seam above)."""
        return [row]

    for f in failure_rows:
        base = failure_to_row(f)
        if not base:
            continue
        for v in range(max(1, args.factor)):
            for candidate in generate_variants(base):
                if not valid_row(candidate):
                    continue
                key = json.dumps(candidate.get("messages"), ensure_ascii=False, sort_keys=True)
                if key not in seen_keys:
                    seen_keys.add(key)
                    out_rows.append(candidate)

    out_rows = [r for r in out_rows if valid_row(r)]
    if not out_rows:
        fail("增强后没有合法行（检查输入格式是否为 messages 形态）")

    os.makedirs(args.out, exist_ok=False)
    out_file = os.path.join(args.out, "train.jsonl")
    with open(out_file, "w", encoding="utf-8") as f:
        for r in out_rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"[error_driven] 基线 {len(train_rows)} 行 + 失败驱动增强 → {len(out_rows)} 行，写出 {out_file}")


if __name__ == "__main__":
    main()
