/**
 * Models that don't answer chat (embeddings, reranking, speech, picture and video makers). A chat message can't test
 * them, so checks leave them alone: judging them that way would switch off models that work.
 */
export const NOT_CHAT_MODEL = /embed|rerank|whisper|transcri|(^|[-_/])tts($|[-_])|dall-?e|stable-diffusion|flux|imagen|(^|[-_/])veo($|[-_])|sora/i;

export const chats = (model: string) => !NOT_CHAT_MODEL.test(model);
