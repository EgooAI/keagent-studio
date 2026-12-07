package main

import (
	"encoding/binary"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestOpeningASRTiming(t *testing.T) {
	first := `{"output":{"text":"今天，","sentence":{"sentence_id":1,"sentence_end":true,"text":"今天，","words":[{"text":"今天","punctuation":"，","begin_time":800,"end_time":1200}]}}}`
	last := `{"output":{"text":"今天，看房","sentence":{"sentence_id":2,"sentence_end":true,"text":"看房","words":[{"text":"看","begin_time":2000,"end_time":2140},{"text":"房","begin_time":2150,"end_time":2500}]}}}`
	raw := []byte("data: " + first + "\n\ndata: " + last + "\n\n")
	cues, err := openingASRPhrases(raw, 3000)
	if err != nil || len(cues) != 2 || len(cues[0]) != 1 || len(cues[1]) != 2 || cues[0][0].Text != "今天，" || cues[0][0].Start != .8 || cues[0][0].End != 1.2 || cues[1][0].End != 2.14 || cues[1][1].Start != 2.15 || cues[1][1].Text != "房" {
		t.Fatalf("%v %v", cues, err)
	}
	for _, bad := range []string{
		last,
		strings.Replace(string(raw), "2140", "3101", 1),
		strings.Replace(string(raw), "2150", "1130", 1),
		strings.Replace(string(raw), "2000", "1100", 1),
		`{"output":{"text":"missing timing"}}`,
	} {
		if _, err := openingASRPhrases([]byte(bad), 3000); err == nil {
			t.Fatal("accepted incomplete timing")
		}
	}
	if cues, err := openingASRPhrases([]byte(`{"output":{"text":""}}`), 3000); err != nil || len(cues) != 0 {
		t.Fatal(err, cues)
	}
}

func TestOpeningASRRevisedWordTiming(t *testing.T) {
	for _, tc := range []struct {
		name                                     string
		duration, start, firstEnd, draftEnd, end int
	}{
		{"9.98s clip", 9967, 1160, 1520, 4800, 9960},
		{"9.70s clip", 9704, 400, 560, 6600, 9703},
	} {
		t.Run(tc.name, func(t *testing.T) {
			draft := fmt.Sprintf(`data: {"output":{"text":"公园","sentence":{"sentence_id":1,"sentence_end":true,"text":"公园","words":[{"text":"公园","begin_time":%d,"end_time":%d,"fixed":false}]}}}`, tc.start, tc.draftEnd)
			final := fmt.Sprintf(`data: {"output":{"text":"公寓到了。","sentence":{"sentence_id":2,"sentence_end":true,"text":"公寓到了。","words":[{"text":"公寓","begin_time":%d,"end_time":%d,"fixed":true},{"text":"到了","punctuation":"。","begin_time":%d,"end_time":%d,"fixed":true}]}}}`, tc.start, tc.firstEnd, tc.draftEnd, tc.end)
			interim := strings.ReplaceAll(final, "true", "false")
			events := strings.Join([]string{draft, interim, final}, "\n\n")
			phrases, err := openingASRPhrases([]byte(events), tc.duration)
			if err != nil || len(phrases) != 2 ||
				!slices.Equal(phrases[0], []openingCue{{"公寓", float64(tc.start) / 1000, float64(tc.firstEnd) / 1000}}) ||
				!slices.Equal(phrases[1], []openingCue{{"到了。", float64(tc.draftEnd) / 1000, float64(tc.end) / 1000}}) {
				t.Fatalf("unexpected revised timing: %v, %v", phrases, err)
			}
		})
	}
}

func TestOpeningASRFormattingSpaces(t *testing.T) {
	raw := `{"output":{"text":"看 A 12 区。","sentence":{"sentence_id":0,"sentence_end":true,"text":"看 A 12 区。","words":[
		{"text":"看","begin_time":800,"end_time":950,"fixed":true},{"text":" ","begin_time":950,"end_time":1000,"fixed":false},
		{"text":"A","begin_time":1000,"end_time":1200},{"text":" ","begin_time":1200,"end_time":1280},
		{"text":"12","begin_time":1300,"end_time":1500},{"text":" ","begin_time":1500,"end_time":1600},
		{"text":"区","punctuation":"。","begin_time":2000,"end_time":2250}
	]}}}`
	phrases, err := openingASRPhrases([]byte("data: "+strings.ReplaceAll(raw, "\n", "")+"\n\n"), 2300)
	if err != nil || len(phrases) != 2 ||
		!slices.Equal(phrases[0], []openingCue{{"看", .8, .95}, {" A", 1, 1.2}, {" 12", 1.3, 1.5}}) ||
		!slices.Equal(phrases[1], []openingCue{{" 区。", 2, 2.25}}) {
		t.Fatalf("unexpected timed phrases: %v, %v", phrases, err)
	}
	compact := strings.ReplaceAll(raw, "看 A 12 区。", "看A12区。")
	phrases, err = openingASRPhrases([]byte(compact), 2300)
	if err != nil || len(phrases) != 2 || !slices.Equal(phrases[0], []openingCue{{"看", .8, .95}, {"A", 1, 1.2}, {" 12", 1.3, 1.5}}) {
		t.Fatalf("lost the explicit separator between Latin letters and numbers: %v, %v", phrases, err)
	}
	for _, bad := range []string{
		strings.Replace(raw, `"fixed":true`, `"fixed":false`, 1),
		strings.Replace(raw, `"text":"A"`, `"text":" "`, 1),
		strings.Replace(raw, `"text":"A"`, `"text":""`, 1),
		strings.Replace(raw, `"text":" "`, `"text":" ","punctuation":"，"`, 1),
		strings.Replace(raw, `"begin_time":1000`, `"begin_time":900`, 1),
		strings.Replace(raw, `"end_time":1200`, `"end_time":null`, 1),
	} {
		if _, err := openingASRPhrases([]byte(bad), 2300); err == nil {
			t.Fatal("accepted incomplete or invalid spoken word timing")
		}
	}
}

func TestOpeningASRWaveLimit(t *testing.T) {
	wav := make([]byte, 44+48000*30)
	copy(wav, "RIFF")
	copy(wav[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(wav[16:], 16)
	wav[20] = 1
	wav[22] = 1
	binary.LittleEndian.PutUint32(wav[24:], 24000)
	wav[34] = 16
	copy(wav[36:], "data")
	binary.LittleEndian.PutUint32(wav[40:], 48000*30)
	if openingWAVDuration(wav) != 30000 || openingWAVDuration(wav[:50]) != 0 {
		t.Fatal("invalid WAV bounds")
	}
}

func TestOpeningTwoLinePages(t *testing.T) {
	text := "今天带大家看一套朝南的三居室。"
	var words []openingCue
	for i, ch := range []rune(text) {
		words = append(words, openingCue{string(ch), float64(i) / 10, float64(i+1) / 10})
	}
	pages := openingCaptionPages(words)
	if len(pages) != 1 || pages[0].Text != text || pages[0].End != words[len(words)-1].End {
		t.Fatal(pages)
	}
	long := append(words, words...)
	pages = openingCaptionPages(long)
	if len(pages) != 2 || pages[0].Text+pages[1].Text != text+text || len([]rune(pages[1].Text)) < 10 {
		t.Fatal(pages)
	}
}
