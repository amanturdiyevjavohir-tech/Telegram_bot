import { GoogleGenAI } from '@google/genai';

export function createGeminiClient(apiKey, model) {
  const ai = new GoogleGenAI({ apiKey });

  return {
    async editImage(imageBuffer, mimeType, sceneDescription) {
      const prompt = `Change only the background and surrounding environment to this scene: ${sceneDescription}. Keep the same person or people, faces, skin tone, clothes, pose, body proportions and original composition unchanged. Do not add, remove or replace people. Preserve realistic lighting and natural colors. Do not add text, watermark, border or logo.`;

      const response = await ai.models.generateContent({
        model,
        contents: [{
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType, data: imageBuffer.toString('base64') } }
          ]
        }],
        config: { responseModalities: ['TEXT', 'IMAGE'] }
      });

      for (const candidate of response.candidates ?? []) {
        for (const part of candidate.content?.parts ?? []) {
          if (part.inlineData?.data) {
            return {
              buffer: Buffer.from(part.inlineData.data, 'base64'),
              mimeType: part.inlineData.mimeType ?? 'image/png'
            };
          }
        }
      }

      throw new Error('Gemini javobida tahrirlangan rasm topilmadi');
    }
  };
}
