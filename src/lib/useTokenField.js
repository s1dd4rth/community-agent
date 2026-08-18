import { useRef, useState, useCallback } from 'react'

// A password field that a password manager can actually fill.
//
// Autofill writes straight into the DOM without firing React's onChange, so a
// controlled `value` stays empty while the box visibly contains a token. Every
// admin sign-in here then did one of two things, both of which look like the
// page is broken:
//
//   isDisabled={!input.trim()}          → the button can never be pressed
//   if (input.trim()) load(input)       → the button does nothing, silently
//
// On 2026-08-02 that made the print page unusable — the field looked full, Load
// was greyed out, and there was no error to explain it.
//
// The fix is to stop trusting React state as the only source. `read()` prefers
// state and falls back to whatever is actually in the input. Astryx's TextInput
// forwards a ref (`ref: mergeRefs(ref, inputRef)`), so the same hook works for
// both its component and a plain <input>.
//
// Two rules that come with it:
//   • never disable a submit button on an empty controlled value
//   • an empty submit must SAY it is empty, because a button that silently does
//     nothing is what hid this for a week
export function useTokenField(initial = '') {
  const [value, setValue] = useState(initial)
  const ref = useRef(null)
  const read = useCallback(
    () => (value || ref.current?.value || '').trim(),
    [value],
  )
  return { value, setValue, ref, read }
}
