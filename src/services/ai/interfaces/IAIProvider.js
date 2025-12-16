/**
 * Base interface for AI providers
 * Defines the contract that all providers must implement
 */
export class IAIProvider {
  /**
   * Starts a voice conversation with the AI provider
   * @param {string} channelId - Audio channel ID
   * @param {Object} config - Conversation configuration
   * @param {string} config.systemPrompt - System prompt
   * @param {Function} config.onAudioReceived - Callback when audio is received
   * @param {Function} config.onTranscription - Callback when a transcription is received
   * @param {Function} config.onFunctionCall - Callback when a function is invoked
   * @returns {Promise<void>}
   */
  async startConversation(channelId, config) {
    throw new Error('Method startConversation must be implemented');
  }

  /**
   * Sends audio to the AI provider
   * @param {string} channelId - Channel ID
   * @param {Buffer} audioData - Audio data in PCM format
   * @returns {Promise<void>}
   */
  async sendAudio(channelId, audioData) {
    throw new Error('Method sendAudio must be implemented');
  }

  /**
   * Sends a text message to the AI provider
   * @param {string} channelId - Channel ID
   * @param {string} message - Text message
   * @returns {Promise<void>}
   */
  async sendMessage(channelId, message) {
    throw new Error('Method sendMessage must be implemented');
  }

  /**
   * Ends the conversation
   * @param {string} channelId - Channel ID
   * @returns {Promise<void>}
   */
  async endConversation(channelId) {
    throw new Error('Method endConversation must be implemented');
  }

  /**
   * Checks if the provider is connected
   * @param {string} channelId - Channel ID
   * @returns {boolean}
   */
  isConnected(channelId) {
    throw new Error('Method isConnected must be implemented');
  }

  /**
   * Returns the provider name
   * @returns {string}
   */
  getProviderName() {
    throw new Error('Method getProviderName must be implemented');
  }
}
