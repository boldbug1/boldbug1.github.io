---
layout: post
title: From Character-Level Gibberish to a 16M-Parameter GPT
permalink: /from-character-level-gibberish-to-a-16m-parameter-gpt/
author: Boldbug
---

Training your own language model from scratch on a single laptop GPU sounds intimidating until you actually sit down and do it. And once you do, you quickly realize the hardest part isn't writing the Transformer architecture. It's all the quiet, unglamorous pipeline bugs, tokenizer headaches, hardware ceilings, and the stack of fundamental questions you have to answer along the way.

This is the story of how this project started: wanting to understand how Transformers actually work from the inside out, building a tiny character-level model from Andrej Karpathy's tutorial, upgrading it into a ~16M-parameter GPT trained on [TinyStories](https://huggingface.co/datasets/roneneldan/TinyStories) on a single RTX 3050 (6GB VRAM), and finally hitting the wall where small models simply run out of road.

You can download the fine-tuned weights and code on Hugging Face: [boldbug1/nanostories](https://huggingface.co/boldbug1/nanostories).

## Character-level gibberish

Before there was a 16M-parameter storyteller, there was a simpler question: how does a bunch of matrix multiplications actually predict the next word?

High-level libraries make it easy to load a pretrained model and call `.generate()`, but they hide the mechanics. To really get it, I started at the bottom with Andrej Karpathy's [*"Let's build GPT: from scratch, in code, spelled out"*](https://www.youtube.com/watch?v=kCc8FmEb1nY) tutorial, working inside an interactive notebook before moving to standalone scripts.

The very first version was a tiny character-level bigram and self-attention model trained on raw text. It worked in the sense that the loss went down, and it spat out text that looked vaguely like English words from across the room, followed by complete gibberish up close.

That first toy model immediately triggered the real learning loop, driven by basic questions:

- Why does character-level tokenization struggle so much? Because the model wastes half its capacity just learning how to spell words letter by letter instead of learning meaning or story structure.
- What is the "residual stream" people keep talking about? Instead of thinking of layers as an assembly line where data gets overwritten at every step, it made much more sense once I viewed the residual path as a shared highway where attention heads and MLPs read information, compute updates, and add them back in.
- How do attention heads actually coordinate? Watching causal masking in code made it click: each token can only look backward, and splitting the embedding dimension across multiple heads lets different heads track different relationships (like syntax vs. subject-verb agreement) in parallel.

## Moving beyond characters

To fix the character-level gibberish, the model needed subword tokens. Instead of pulling in a black-box tokenizer right away, I wrote a pure-Python byte-level Byte-Pair Encoding (`SimpleBPE`) tokenizer from scratch to see how vocabularies are actually built.

Watching BPE iteratively count adjacent byte pairs and merge the most frequent ones into a 4,096-token vocabulary answered another big question: how do modern LLMs handle arbitrary text without "unknown token" errors? By falling back to raw UTF-8 bytes at the base level (0–255), any string can be encoded cleanly, while common words and suffixes get compressed into single token IDs.

Once I understood the mechanics, I switched to Hugging Face's Rust-backed [`tokenizers`](https://github.com/huggingface/tokenizers) library for speed and scaled the architecture up into a proper small GPT:

- 8 Transformer layers, 6 attention heads (384 embedding dimensions, 64 per head)
- 512-token context window
- 4,096 byte-level BPE vocabulary (~16M parameters total)
- Mixed precision (`bfloat16`) and PyTorch's `F.scaled_dot_product_attention` (which uses FlashAttention under the hood on CUDA)

It trained on my laptop's RTX 3050, and for the first time, the output wasn't gibberish. It was readable, coherent English children's stories.

## Training stability, wasted data, and duplicated code

Getting readable text was a win, but auditing the first working version (`train.py` and `generate.py`) surfaced several classic bottlenecks holding it back.

Training used a flat `5e-4` learning rate for all 8,000 steps with no warmup, no cosine decay, and no gradient clipping, so early steps could be rocky and late steps bounced around instead of settling cleanly. `token_embedding_table` and `lm_head` were separate matrices, adding ~1.57M redundant parameters, and default PyTorch embedding initialization (`std = 1.0`) inflated initial logits. On top of that, `train.py` downloaded 100 MB of TinyStories, then sliced `[:50_000_000]` characters, discarding half the data and splitting a single text stream 90/10 instead of using the official validation split. Meanwhile, `generate.py` duplicated every model class from `train.py`, hardcoded hyperparameters, and recomputed attention over the entire context for every single new token.

To clean it up, I extracted `GPTConfig` and `GPTLanguageModel` into `model.py` and modernized the blocks with <span class="sn" data-note="Rotary Position Embeddings rotate query and key vectors by an angle proportional to token position, encoding relative distance directly in attention.">RoPE</span> instead of learned absolute position tables, `RMSNorm`, `GELU`, weight tying, and scaled residual initialization (`0.02 / sqrt(2 * n_layer)`). In `train.py`, I added linear warmup + cosine LR decay, gradient clipping (`1.0`), separate weight-decay groups (only decaying 2D+ weights, not norms), `GradScaler` for `float16` fallback, and a resumable checkpoint format that saves `config` alongside the weights. I also pre-tokenized `dataset.txt` (26.85M tokens) and TinyStories' official `validation` split (2.62M tokens) into `uint16` `.bin` files read via `np.memmap`, avoiding repeated tokenization on startup, and added a <span class="sn" data-note="Caches past Key and Value tensors across autoregressive decoding steps so each new token only attends over stored history rather than recomputing it.">KV-cache</span> in `generate()` so each new token only computes attention for itself instead of re-reading the entire prompt history.

Side lesson along the way: turning on `--grad-accum 2` immediately made each training step take twice as long. Not because of a bug, but because each step was literally doing 2x the forward/backward passes before updating weights. Dropping back to `--grad-accum 1` restored the original step speed.

## The never-ending story bug

After retraining the upgraded base model, the stories sounded noticeably cleaner, except for one weird habit: whenever a story finished, instead of stopping, the model immediately wrote `"Once upon a time..."` and started a brand new story.

At first, it looked like a decoding bug in `generate.py`. I checked `stop_id` (`0` for `<|endoftext|>`), checked the loop's break condition, and then finally inspected `data/train.bin`:

```text
stop_id count in train.bin: 0
```

Zero. The `dataset.txt` on disk separated stories with blank lines (`\n\n`), not `<|endoftext|>`. The model had literally never seen the stop token during pretraining, so when one story ended, it did the only thing it had ever seen in its training data: start another one.

Re-pretraining from scratch just to add a stop token felt like a waste of time and compute. This led directly to another core question: how do base models learn to follow instructions and know when to stop talking? The answer was Supervised Fine-Tuning (`finetune.py`).

I extracted individual stories from `dataset.txt` and `dataset_val.txt`, pulled 1 to 2 topic words from the opening sentences of each story, and wrapped them into chat pairs:

```text
User: I want to hear a story about a lion and a rabbit.
Assistant: Once upon a time...<|endoftext|>
```

During training, I masked the `User:` prompt and padding tokens with `-100` (`ignore_index=-100` in `cross_entropy`), so the model was graded only on writing the `Assistant:` story and ending with `<|endoftext|>`. In just 1,000 fine-tuning steps at a gentle `5e-5` learning rate, the model learned both the chat format and when to stop.

## Where it still hits a wall

Even with a clean pipeline, RoPE, KV-cached generation, and chat fine-tuning, pushing the model with different prompts makes two hard truths obvious.

First, generic plots and weak out-of-distribution generalization: when you ask for something familiar in the TinyStories universe (a lost puppy, a sharing lesson, a trip to the park), the output is coherent and sweet. When you ask for plots, characters, or twists it didn't see in training, it falls back to safe, generic story templates.

Second, you can't prompt-engineer your way out of capacity and data limits. A ~16M-parameter model trained on ~100 MB of children's stories simply doesn't have the parameter budget or world knowledge to invent complex, novel plots on command. Scaling up to hundreds of millions of parameters and tens of gigabytes of diverse text would solve much of that, but on a single 6GB laptop GPU with limited time and compute, that's where the practical ceiling sits.

Building a tiny LLM from scratch won't rival frontier models, and it shouldn't have to. Going from a character-level notebook script spitting out gibberish to a KV-cached, fine-tuned 16M-parameter model taught me far more than any high-level tutorial ever could. Every bug, whether it was watching `grad_accum` double step time, discovering `stop_id` was missing from `train.bin`, or masking prompts with `-100` in SFT, forced me to understand what is actually happening inside the weights and data pipeline.

Links from the project: [boldbug1/nanostories on Hugging Face](https://huggingface.co/boldbug1/nanostories), [roneneldan/TinyStories](https://huggingface.co/datasets/roneneldan/TinyStories), Andrej Karpathy's [Let's build GPT](https://www.youtube.com/watch?v=kCc8FmEb1nY) & [nanoGPT](https://github.com/karpathy/nanoGPT), [PyTorch](https://pytorch.org/), [Hugging Face Tokenizers](https://github.com/huggingface/tokenizers), and [Hugging Face Datasets](https://github.com/huggingface/datasets).
