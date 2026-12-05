package com.jaroai.app;

import android.content.Context;
import android.text.InputType;
import android.util.AttributeSet;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.WebView;

/**
 * Custom WebView that preserves native Android IME predictive text, spell-check,
 * auto-correction, and sentence capitalization (WhatsApp-style keyboard behavior)
 * across OEM keyboards for standard text inputs and the chat box.
 */
public class JaroWebView extends WebView {

    public JaroWebView(Context context) {
        super(context);
    }

    public JaroWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public JaroWebView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        InputConnection ic = super.onCreateInputConnection(outAttrs);
        if (ic == null || outAttrs == null) {
            return ic;
        }

        int inputClass = outAttrs.inputType & InputType.TYPE_MASK_CLASS;
        int variation = outAttrs.inputType & InputType.TYPE_MASK_VARIATION;

        boolean isSensitiveOrPassword =
                variation == InputType.TYPE_TEXT_VARIATION_PASSWORD
                || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
                || variation == InputType.TYPE_TEXT_VARIATION_URI
                || variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS;

        if (inputClass == InputType.TYPE_CLASS_TEXT && !isSensitiveOrPassword) {
            boolean isMultiline = (outAttrs.inputType & InputType.TYPE_TEXT_FLAG_MULTI_LINE) != 0;
            outAttrs.inputType &= ~InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
            if (isMultiline
                    || variation == InputType.TYPE_TEXT_VARIATION_WEB_EDIT_TEXT
                    || variation == InputType.TYPE_TEXT_VARIATION_NORMAL) {
                outAttrs.inputType = (outAttrs.inputType & ~InputType.TYPE_MASK_VARIATION)
                        | InputType.TYPE_TEXT_VARIATION_SHORT_MESSAGE;
            }
            outAttrs.inputType |= InputType.TYPE_TEXT_FLAG_AUTO_CORRECT;
            if ((outAttrs.inputType & InputType.TYPE_TEXT_FLAG_CAP_WORDS) == 0
                    && (outAttrs.inputType & InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS) == 0) {
                outAttrs.inputType |= InputType.TYPE_TEXT_FLAG_CAP_SENTENCES;
            }
            outAttrs.imeOptions &= ~EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
        }
        return ic;
    }
}
