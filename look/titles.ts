const leadingEmoji = /^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}][\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}]*\s*)+/u;

export const listTitle = (title: string) => title.replace(leadingEmoji, "") || title;
