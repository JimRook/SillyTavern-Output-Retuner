# Inline Regen — SillyTavern Extension  v1.8

Select any portion of an AI message and regenerate **only that fragment**.
Optionally type a guidance note to steer the rewrite in a specific direction.

---

## Installation

1. Copy the `inline-regen/` folder into:
   ```
   SillyTavern/data/<your-username>/extensions/third-party/inline-regen/
   ```
2. Reload SillyTavern, then go to **Extensions → Manage Extensions** and enable **Inline Regen**.

---

## Usage

1. **Select** any text inside an AI message bubble.
2. A small panel appears below the selection with a text field and a **↻ Regen** button.
3. Optionally type a **guidance note** in the field (e.g. *"make it funnier"*, *"use a metaphor"*).
4. Press **Enter** or click **↻ Regen**. The fragment is replaced in-place and the chat is saved.

---

## Notes

- Only works on AI messages, not user turns.
- Uses `generateRaw()` — no swipe is created, chat history is not touched.
- Strips thinking tokens (Gemma 4, DeepSeek-R1, Mistral, etc.) from both the stored message and the model's response.
- If the same phrase appears more than once in a message, the first occurrence is replaced.
- Requires SillyTavern ≥ 1.12.0.
