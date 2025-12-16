import { OpenAIProvider } from '../providers/OpenAIProvider.js';
// import { AnthropicProvider } from '../providers/AnthropicProvider.js';
// import { GoogleProvider } from '../providers/GoogleProvider.js';
import { logger } from '../../../config/config.js';

/**
 * Factory to create AI provider instances
 * Centralizes provider creation and configuration
 */
export class AIProviderFactory {
  /**
   * Creates an AI provider instance based on configuration
   * @param {string} providerName - Provider name ('openai', 'anthropic', 'google', etc.)
   * @param {Object} config - Provider configuration
   * @returns {IAIProvider} Provider instance
   */
  static create(providerName, config = {}) {
    const normalizedName = providerName.toLowerCase() || 'openai';

    switch (normalizedName) {
      case 'openai':
        return new OpenAIProvider({
          apiKey: config.apiKey || process.env.OPENAI_API_KEY,
          realtimeUrl: config.realtimeUrl || process.env.REALTIME_URL || 'wss://api.openai.com/v1/realtimemodel=gpt-4o-realtime-preview-2024-12-17',
          vadThreshold: config.vadThreshold || parseFloat(process.env.VAD_THRESHOLD) || 0.6,
          vadPrefixPadding: config.vadPrefixPadding || parseInt(process.env.VAD_PREFIX_PADDING_MS) || 200,
          vadSilenceDuration: config.vadSilenceDuration || parseInt(process.env.VAD_SILENCE_DURATION_MS) || 600,
          tools: config.tools || []
        });

      // case 'anthropic':
      //   return new AnthropicProvider({
      //     apiKey: config.apiKey || process.env.ANTHROPIC_API_KEY,
      //     // ... other settings
      //   });

      // case 'google':
      //   return new GoogleProvider({
      //     apiKey: config.apiKey || process.env.GOOGLE_API_KEY,
      //     // ... other settings
      //   });

      default:
        logger.warn(`Unknown AI provider: ${providerName}, falling back to OpenAI`);
        return AIProviderFactory.create('openai', config);
    }
  }

  /**
   * Lists all available providers
   * @returns {string[]} Array with provider names
   */
  static getAvailableProviders() {
    return ['openai']; // Add others when implemented
  }

  /**
   * Checks if a provider is available
   * @param {string} providerName - Provider name
   * @returns {boolean}
   */
  static isProviderAvailable(providerName) {
    return AIProviderFactory.getAvailableProviders().includes(providerName.toLowerCase());
  }
}
