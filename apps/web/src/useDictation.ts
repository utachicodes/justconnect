import { useCallback, useEffect, useRef, useState } from "react";
import { resolveDictationLanguage } from "@justconnect/core";

/**
 * Siri-style dictation over the Web Speech API.
 *
 * Platform facts (iOS Safari / Chrome): `SpeechRecognition` is the standard
 * name, `webkitSpeechRecognition` the prefixed one — feature-detect both.
 * Recognition runs on Apple's/Google's servers, so it needs a network
 * connection and a user gesture; when unsupported we report `supported:
 * false` and the UI hides the mic instead of showing a dead button.
 */

interface RecognitionResultItem {
  readonly isFinal: boolean;
  0: { readonly transcript: string };
}
interface RecognitionResultList {
  readonly length: number;
  [index: number]: RecognitionResultItem;
}
interface RecognitionEventLike {
  readonly resultIndex: number;
  readonly results: RecognitionResultList;
}
interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionCtor = new () => RecognitionLike;

function recognitionCtor(): RecognitionCtor | undefined {
  const w = window as unknown as Record<string, unknown>;
  const ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as RecognitionCtor | undefined;
  return typeof ctor === "function" ? ctor : undefined;
}

export type DictationError =
  | "not-allowed"
  | "no-speech"
  | "network"
  | "language-not-supported"
  | "aborted"
  | "unknown";

const ERROR_MESSAGES: Record<DictationError, string> = {
  "not-allowed": "Microphone permission denied. Allow mic access in your browser settings, then try again.",
  "no-speech": "I didn't hear anything. Tap the mic and speak.",
  network: "Dictation needs internet on this device. Check your connection.",
  "language-not-supported": "This device doesn't support dictation in that language yet. Try another language.",
  aborted: "",
  unknown: "Dictation failed. Tap the mic to try again.",
};

export function friendlyDictationError(error: string): DictationError {
  switch (error) {
    case "not-allowed":
    case "service-not-allowed":
      return "not-allowed";
    case "no-speech":
      return "no-speech";
    case "network":
      return "network";
    case "language-not-supported":
      return "language-not-supported";
    case "aborted":
      return "aborted";
    default:
      return "unknown";
  }
}

/**
 * @param onFinal  called with each finalized transcript segment
 * @param languageId  DICTATION_LANGUAGES id ("device" = follow device)
 */
export function useDictation(onFinal: (text: string) => void, languageId: string) {
  const [supported] = useState(() => recognitionCtor() !== undefined);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string>("");

  const recognitionRef = useRef<RecognitionLike | null>(null);
  const onFinalRef = useRef(onFinal);
  const languageRef = useRef(languageId);
  // Latest-value refs: updated post-commit; reads only happen in
  // recognition callbacks / start(), never during render.
  useEffect(() => {
    onFinalRef.current = onFinal;
  }, [onFinal]);
  useEffect(() => {
    languageRef.current = languageId;
  }, [languageId]);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || recognitionRef.current) return;
    setError("");
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = resolveDictationLanguage(languageRef.current, navigator.language);
    recognition.onresult = (event) => {
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        const transcript = result[0].transcript;
        if (result.isFinal) {
          if (transcript.trim()) onFinalRef.current(transcript);
        } else {
          interimText += transcript;
        }
      }
      setInterim(interimText);
    };
    recognition.onerror = (event) => {
      const kind = friendlyDictationError(event.error);
      setError(ERROR_MESSAGES[kind]);
      setInterim("");
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
      setInterim("");
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      // Already started (double-tap); the live session keeps running.
    }
  }, []);

  const toggle = useCallback(() => {
    if (listening) stop();
    else start();
  }, [listening, start, stop]);

  useEffect(
    () => () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    },
    [],
  );

  return { supported, listening, interim, error, toggle, start, stop, setError };
}
