"""Profile style derivation and post vibe scoring."""

from __future__ import annotations

import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Sequence
from urllib.request import Request, urlopen

from .config import (
    FOLLOW_THRESHOLD,
    LIKE_THRESHOLD,
    RADAR_VIBE_CRITERIA,
    STOPWORDS,
    WORD_RE,
    ensure_tools_path,
)

ensure_tools_path()
from loop.agent import decisions


def normalize_following(raw: Any) -> List[Dict[str, str]]:
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, str]] = []
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, str):
            handle = item.strip().lstrip("@")
            name = ""
            signature = ""
        elif isinstance(item, dict):
            handle = str(item.get("handle") or item.get("uniqueId") or "").strip().lstrip("@")
            name = str(item.get("name") or item.get("nickname") or "").strip()[:80]
            signature = str(item.get("signature") or item.get("bio") or "").strip().replace("\n", " ")[:120]
        else:
            continue
        key = handle.lower()
        if not key or key in seen:
            continue
        seen.add(key)
        out.append({"handle": handle, "name": name, "signature": signature})
        if len(out) >= 40:
            break
    return out


def normalize_recent_posts(raw: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        caption = str(item.get("caption") or item.get("desc") or "").strip().replace("\n", " ")[:240]
        raw_tags = item.get("hashtags")
        hashtags: List[str] = []
        if isinstance(raw_tags, list):
            for t in raw_tags:
                clean = str(t or "").strip().lstrip("#").lower()
                if clean and clean not in hashtags:
                    hashtags.append(clean)
        audio_title = str(item.get("audio_title") or "").strip()[:100]
        if not caption and not hashtags:
            continue
        key = caption[:60].lower()
        if key and key in seen:
            continue
        if key:
            seen.add(key)
        out.append({"caption": caption, "hashtags": hashtags[:12], "audio_title": audio_title})
        if len(out) >= 20:
            break
    return out


def normalize_locale(locale: str = "") -> str:
    code = str(locale or "").strip().lower()
    return "vi" if code.startswith(("vi", "vn")) else "en"


def _call_style_llm(prompt: str, *, log_label: str = "style synthesis") -> Optional[str]:
    gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
    qwen_key = os.environ.get("QWEN_API_KEY") or ""
    qwen_endpoint = (os.environ.get("QWEN_OPENAI_COMPATIBLE_ENDPOINT") or "").strip()
    openai_key = os.environ.get("OPENAI_API_KEY") or ""

    if not gemini_key and not (qwen_key and qwen_endpoint) and not openai_key:
        return None

    if gemini_key:
        model = os.environ.get("AGENT_PLATFORM_LLM_MODEL", "gemini-3.5-flash-lite")
        try:
            url = (
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"{model}:generateContent?key={gemini_key}"
            )
            payload = {"contents": [{"parts": [{"text": prompt}]}]}
            req = Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            text = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            )
            cleaned = str(text or "").strip()[:1000]
            if cleaned:
                return cleaned
        except Exception as exc:
            err_detail = f"{type(exc).__name__}: {getattr(exc, 'code', '')}".strip(": ")
            print(f"[radar-app] Gemini {log_label} failed ({model}): {err_detail}", file=sys.stderr)

    if (qwen_key and qwen_endpoint) or openai_key:
        try:
            endpoint = qwen_endpoint.rstrip("/") if (qwen_key and qwen_endpoint) else "https://api.openai.com/v1"
            if not endpoint.endswith("/chat/completions"):
                endpoint = f"{endpoint}/chat/completions"
            api_key = qwen_key if (qwen_key and qwen_endpoint) else openai_key
            model = (os.environ.get("QWEN_CHAT_MODEL") or "gpt-4o-mini") if (qwen_key and qwen_endpoint) else "gpt-4o-mini"
            payload = {
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "temperature": 0.3,
            }
            req = Request(
                endpoint,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
                method="POST",
            )
            with urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            text = data.get("choices", [{}])[0].get("message", {}).get("content", "")
            cleaned = str(text or "").strip()[:1000]
            if cleaned:
                return cleaned
        except Exception as exc:
            err_detail = f"{type(exc).__name__}: {getattr(exc, 'code', '')}".strip(": ")
            print(f"[radar-app] OpenAI/Qwen {log_label} failed: {err_detail}", file=sys.stderr)

    return None


def _format_adjustment_items(items: Sequence[Dict[str, Any]]) -> str:
    lines: List[str] = []
    for it in items[:15]:
        if not isinstance(it, dict):
            continue
        handle = str(it.get("author_handle") or "").strip().lstrip("@")
        name = str(it.get("author_name") or "").strip()[:80]
        author = f"@{handle}" if handle else (name or "unknown")
        cap = str(it.get("caption") or "").replace("\n", " ").strip()[:200]
        score = it.get("vibe_score")
        score_txt = f" (score {float(score):.1f})" if score is not None else ""
        lines.append(f"- {author}{score_txt}: {cap or '(no caption)'}")
    return "\n".join(lines)


def improve_style_llm(
    current_style: str,
    should_like: Sequence[Dict[str, Any]],
    should_avoid: Sequence[Dict[str, Any]],
    *,
    locale: str = "en",
) -> Optional[str]:
    like_txt = _format_adjustment_items(should_like)
    avoid_txt = _format_adjustment_items(should_avoid)
    if not like_txt and not avoid_txt:
        return None
    lang = normalize_locale(locale)
    cur = (current_style or "").strip() or ("(trống)" if lang == "vi" else "(empty)")
    if lang == "vi":
        prompt = (
            "Cập nhật và cải thiện mô tả phong cách nội dung bên dưới dựa trên phản hồi chỉnh sửa của người dùng.\n"
            "Giữ lại các chủ đề đúng hiện có, bổ sung/mở rộng theo các bài người dùng muốn THÍCH, và bổ sung vào mục Tránh các kiểu nội dung người dùng chuyển sang NGOÀI CHỦ ĐỀ.\n"
            "Trả về bằng tiếng Việt dưới dạng văn bản thuần (plain text) với ĐÚNG 5 dòng có nhãn sau (không markdown, không gạch đầu dòng, không thêm chữ thừa):\n"
            "Chủ đề chính: <các chủ đề chính tài khoản tạo hoặc tập trung, cách nhau bằng dấu phẩy>\n"
            "Sở thích liên quan: <các chủ đề mở rộng suy ra từ phản hồi và creator phù hợp, cách nhau bằng dấu phẩy>\n"
            "Giọng điệu / Vibe: <phong cách thể hiện và cảm xúc, cách nhau bằng dấu phẩy>\n"
            "Ngôn ngữ: <tất cả ngôn ngữ phù hợp>\n"
            "Tránh: <các nhóm nội dung lệch vibe cần bỏ qua, cách nhau bằng dấu phẩy>\n\n"
            f"Phong cách hiện tại:\n{cur}\n\n"
            f"Người dùng chuyển từ Ngoài chủ đề -> Đã thích:\n{like_txt or '(không có)'}\n\n"
            f"Người dùng chuyển từ Đã thích -> Ngoài chủ đề:\n{avoid_txt or '(không có)'}"
        )
    else:
        prompt = (
            "Refine and improve the profile style description below based on the user's manual scoring corrections.\n"
            "Preserve valid existing preferences, expand toward posts the user moved to LIKED, and add patterns from posts moved to OFF-TOPIC into Avoid.\n"
            "Return in English as plain text with EXACTLY these 5 labeled lines (no markdown, no bullets, no extra text):\n"
            "Core topics: <comma-separated main themes the account creates or focuses on>\n"
            "Adjacent interests: <comma-separated broader themes inferred from liked feedback>\n"
            "Tone / Vibe: <comma-separated delivery style and emotional register>\n"
            "Languages: <all relevant languages>\n"
            "Avoid: <comma-separated off-vibe categories to skip>\n\n"
            f"Current style:\n{cur}\n\n"
            f"User moved Off-topic -> Liked:\n{like_txt or '(none)'}\n\n"
            f"User moved Liked -> Off-topic:\n{avoid_txt or '(none)'}"
        )
    return _call_style_llm(prompt, log_label="style improvement")


def synthesize_style_llm(
    platform: str,
    handle: str,
    display_name: str,
    bio: str,
    following: Sequence[Dict[str, str]],
    recent_posts: Sequence[Dict[str, Any]],
    locale: str = "en",
) -> Optional[str]:
    context_lines = [
        f"Platform: {platform or 'tiktok'}",
        f"Handle: @{handle}" if handle else "",
        f"Display name: {display_name}" if display_name else "",
        f"Bio: {bio}" if bio else "",
    ]
    if recent_posts:
        posts_txt = "; ".join(
            f"{p.get('caption', '')}" + (f" [#{', #'.join(p['hashtags'][:5])}]" if p.get("hashtags") else "")
            for p in recent_posts[:10]
        )
        context_lines.append(f"Recent posts: {posts_txt}")
    if following:
        follows_txt = ", ".join(
            f"@{f['handle']}"
            + (f" ({' - '.join(x for x in (f.get('name', ''), f.get('signature', '')) if x)[:70]})" if (f.get("name") or f.get("signature")) else "")
            for f in following[:20]
        )
        context_lines.append(f"Following: {follows_txt}")

    lang = normalize_locale(locale)
    if lang == "vi":
        prompt = (
            "Tóm tắt phong cách nội dung và gu xem feed của tài khoản mạng xã hội này bằng tiếng Việt "
            "dưới dạng văn bản thuần (plain text) với ĐÚNG 5 dòng có nhãn sau (không markdown, không gạch đầu dòng, không thêm chữ thừa):\n"
            "Chủ đề chính: <các chủ đề chính tài khoản tạo hoặc tập trung, cách nhau bằng dấu phẩy>\n"
            "Sở thích liên quan: <các chủ đề mở rộng suy ra từ những creator đang follow, cách nhau bằng dấu phẩy>\n"
            "Giọng điệu / Vibe: <phong cách thể hiện và cảm xúc, cách nhau bằng dấu phẩy>\n"
            "Ngôn ngữ: <tất cả ngôn ngữ xuất hiện trong bài đăng VÀ các creator đang follow>\n"
            "Tránh: <các nhóm nội dung lệch vibe cần bỏ qua, ví dụ: quảng cáo thương hiệu, spam, drama không liên quan>\n\n"
            + "\n".join(line for line in context_lines if line)
        )
    else:
        prompt = (
            "Summarize this social media profile's content style and feed taste in English as plain text with "
            "EXACTLY these 5 labeled lines (no markdown, no bullets, no extra text):\n"
            "Core topics: <comma-separated main themes the account creates or focuses on>\n"
            "Adjacent interests: <comma-separated broader themes inferred from followed creators>\n"
            "Tone / Vibe: <comma-separated delivery style and emotional register>\n"
            "Languages: <all languages seen in the account's posts AND followed creators>\n"
            "Avoid: <comma-separated off-vibe categories to skip, e.g. brand ads, spam, unrelated drama>\n\n"
            + "\n".join(line for line in context_lines if line)
        )

    return _call_style_llm(prompt, log_label="style synthesis")


def derive_style_from_following(
    bio: str,
    following: Sequence[Dict[str, str]],
    recent_posts: Optional[Sequence[Dict[str, Any]]] = None,
    *,
    platform: str = "",
    handle: str = "",
    display_name: str = "",
    use_llm: bool = False,
    locale: str = "en",
) -> str:
    posts = list(recent_posts or [])
    if use_llm:
        llm_style = synthesize_style_llm(platform, handle, display_name, bio, following, posts, locale=locale)
        if llm_style:
            return llm_style

    tag_counts: Dict[str, int] = {}
    kw_counts: Dict[str, int] = {}
    for p in posts:
        for t in p.get("hashtags") or []:
            tag = str(t).strip().lstrip("#").lower()
            if tag:
                tag_counts[tag] = tag_counts.get(tag, 0) + 2
        for tok in WORD_RE.findall(str(p.get("caption") or "").lower()):
            if tok not in STOPWORDS and not tok.isdigit():
                kw_counts[tok] = kw_counts.get(tok, 0) + 1
    for tok in WORD_RE.findall(bio.lower()):
        if tok not in STOPWORDS and not tok.isdigit():
            kw_counts[tok] = kw_counts.get(tok, 0) + 2
    for f in following[:25]:
        for tok in WORD_RE.findall(str(f.get("signature") or "").lower()):
            if tok not in STOPWORDS and not tok.isdigit():
                kw_counts[tok] = kw_counts.get(tok, 0) + 1

    top_tags = [f"#{k}" for k, _ in sorted(tag_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:6]]
    top_kws = [
        k for k, v in sorted(kw_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        if f"#{k}" not in top_tags and v >= 2
    ][:6]

    is_vi = normalize_locale(locale) == "vi"
    parts: List[str] = []
    themes = top_tags + top_kws
    if themes:
        parts.append(("Chủ đề: " if is_vi else "Themes: ") + ", ".join(themes[:8]))
    if bio.strip():
        parts.append(("Tiểu sử: " if is_vi else "Bio: ") + bio.strip()[:160])
    if posts:
        sample_caps = [str(p.get("caption") or "")[:90] for p in posts[:3] if p.get("caption")]
        if sample_caps:
            parts.append(("Nội dung gần đây: " if is_vi else "Recent content: ") + " | ".join(sample_caps))
    if following:
        creator_bits: List[str] = []
        for f in following[:15]:
            label = f"@{f['handle']}"
            extra = " - ".join(x for x in (f.get("name") or "", f.get("signature") or "") if x)
            if extra:
                label = f"{label} ({extra[:60]})"
            creator_bits.append(label)
        follows_label = f"Đang follow ({len(following)}): " if is_vi else f"Follows ({len(following)}): "
        parts.append(follows_label + ", ".join(creator_bits))
    return " | ".join(parts)[:700]


def assess_post(post: Dict[str, Any], style_description: str, frame_data_url: str = "") -> Dict[str, Any]:
    style = (style_description or "").strip()
    if not style:
        return {
            "score": 0.0,
            "should_like": False,
            "should_follow": False,
            "method": "no_style",
        }

    score: Optional[float] = None
    method = "keyword_fallback"
    try:
        item = {
            "id": "0",
            "caption": str(post.get("caption") or post.get("title") or "").replace("\n", " ").strip()[:600],
            "creator": str(post.get("author_name") or post.get("author_handle") or "").strip()[:100],
            "handle": str(post.get("author_handle") or "").strip()[:80],
            "audio": str(post.get("audio_title") or "").strip()[:80],
        }
        img_match = re.match(r"^data:(image/[^;]+);base64,(.+)$", frame_data_url or "", re.DOTALL)
        if img_match:
            mime_type, b64_data = img_match.group(1), img_match.group(2).strip()
            decision_input: Any = [
                {"type": "text", "text": json.dumps({"target_style": style, "post": item}, ensure_ascii=False)},
                {"type": "image", "data": b64_data, "mime_type": mime_type},
            ]
            instructions = (
                "How well does this post match the target profile style? "
                "Inspect BOTH the attached 3-second video frame (on-screen text, hook, visuals, creator aesthetic) "
                "AND caption/creator metadata. Match ANY listed topic in Core topics or Adjacent interests across "
                "any listed Language, and penalize items matching Avoid."
            )
            chosen_method = "vibe_vision"
        else:
            decision_input = {"target_style": style, "post": item}
            instructions = (
                "How well does this post match the target profile style? "
                "Match ANY listed topic in Core topics or Adjacent interests across any listed Language, "
                "and penalize items matching Avoid. Judge on actual caption/creator meaning, ignoring generic hashtag stuffing."
            )
            chosen_method = "vibe_ai"

        questions = {
            "0": {
                "type": "score",
                "instructions": instructions,
                "criteria": RADAR_VIBE_CRITERIA,
            }
        }
        answers = decisions.system_one(decision_input, questions, timeout=15.0)
        ans = answers.get("0")
        if isinstance(ans, dict) and ans.get("score") is not None and float(ans["score"]) >= 0.0:
            score = round(float(ans["score"]), 2)
            method = chosen_method
    except Exception:
        score = None

    if score is None:
        # ponytail: heuristic fallback when no LLM key is configured; upgrade when TYPESAFE_API_KEY is set
        style_tokens = {tok.lower() for tok in WORD_RE.findall(style) if tok.lower() not in STOPWORDS}
        haystack = " ".join([
            str(post.get("caption") or ""),
            str(post.get("author_name") or ""),
            str(post.get("author_handle") or ""),
            str(post.get("audio_title") or ""),
            " ".join(str(t) for t in (post.get("hashtags") or [])),
        ]).lower()
        hay_tokens = set(WORD_RE.findall(haystack))
        matches = len(style_tokens & hay_tokens)
        if matches == 0 and style_tokens:
            matches = sum(1 for tok in style_tokens if len(tok) >= 4 and tok in haystack)
        score = min(3.0, round(matches * 1.1, 2))
        method = "keyword_fallback"

    return {
        "score": score,
        "should_like": score >= LIKE_THRESHOLD,
        "should_follow": score >= FOLLOW_THRESHOLD,
        "method": method,
    }
