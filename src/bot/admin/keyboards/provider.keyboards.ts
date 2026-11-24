import { InlineKeyboard } from "grammy";

export function getProvidersKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("🔄 به‌روزرسانی موجودی", "providers:refresh");
}
