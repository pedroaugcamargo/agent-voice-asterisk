import { AIProviderFactory } from './factory/AIProviderFactory.js';
import { logger } from '../../config/config.js';
import { saveTranscriptionToDatabase } from '../recording/recordingService.js';

/**
 * High-level service for interacting with AI providers
 * Orchestrates calls and abstracts implementation details
 */
export class AIService {
  constructor(providerName = null) {
    const provider = providerName || process.env.AI_PROVIDER || 'openai';
    this.provider = AIProviderFactory.create(provider);
    this.activeConversations = new Map(); // channelId -> conversation state
    logger.info(`[AI Service] Initialized with provider: ${this.provider.getProviderName()}`);
  }

  /**
   * Starts a voice conversation
   * @param {string} channelId - Channel ID
   * @param {Object} options - Conversation options
   * @returns {Promise<void>}
   */
  async startConversation(channelId, options = {}) {
    try {
      const {
        systemPrompt,
        onAudioReceived,
        onTranscription,
        onFunctionCall,
        initialMessage
      } = options;

      // Configure callbacks
      const conversationState = {
        channelId,
        systemPrompt,
        startTime: new Date(),
        isActive: false
      };

      await this.provider.startConversation(channelId, {
        systemPrompt,
        onAudioReceived: (chId, audio) => {
          if (onAudioReceived) {
            onAudioReceived(chId, audio);
          }
        },
        onTranscription: async (chId, role, text) => {
          // Automatically save transcription
          await saveTranscriptionToDatabase(chId, role, text, new Date());
          
          if (onTranscription) {
            onTranscription(chId, role, text);
          }
        },
        onFunctionCall: (chId, functionCall) => {
          if (onFunctionCall) {
            onFunctionCall(chId, functionCall);
          }
        }
      });

      conversationState.isActive = true;
      this.activeConversations.set(channelId, conversationState);

      // Send initial message if provided
      if (initialMessage) {
        await this.sendMessage(channelId, initialMessage);
      }

      logger.info(`[AI Service] Conversation started for channel ${channelId}`);
    } catch (error) {
      logger.error(`[AI Service] Error starting conversation for ${channelId}: ${error.message}`);
      throw error;
    }
  }

  /**
   * Sends audio to the AI provider
   * @param {string} channelId - Channel ID
   * @param {Buffer} audioData - Audio data
   * @returns {Promise<void>}
   */
  async sendAudio(channelId, audioData) {
    try {
      if (!this.isConnected(channelId)) {
        throw new Error(`No active connection for channel ${channelId}`);
      }

      await this.provider.sendAudio(channelId, audioData);
    } catch (error) {
      logger.error(`[AI Service] Error sending audio for ${channelId}: ${error.message}`);
      throw error;
    }
  }

  /**
   * Sends a text message
   * @param {string} channelId - Channel ID
   * @param {string} message - Text message
   * @returns {Promise<void>}
   */
  async sendMessage(channelId, message) {
    try {
      if (!this.isConnected(channelId)) {
        throw new Error(`No active connection for channel ${channelId}`);
      }

      await this.provider.sendMessage(channelId, message);
      logger.info(`[AI Service] Message sent for channel ${channelId}: ${message.substring(0, 50)}...`);
    } catch (error) {
      logger.error(`[AI Service] Error sending message for ${channelId}: ${error.message}`);
      throw error;
    }
  }

  /**
   * Ends the conversation
   * @param {string} channelId - Channel ID
   * @returns {Promise<void>}
   */
  async endConversation(channelId) {
    try {
      await this.provider.endConversation(channelId);
      this.activeConversations.delete(channelId);
      logger.info(`[AI Service] Conversation ended for channel ${channelId}`);
    } catch (error) {
      logger.error(`[AI Service] Error ending conversation for ${channelId}: ${error.message}`);
      throw error;
    }
  }

  /**
   * Checks if there is an active connection
   * @param {string} channelId - Channel ID
   * @returns {boolean}
   */
  isConnected(channelId) {
    return this.provider.isConnected(channelId);
  }

  /**
   * Returns information about the conversation
   * @param {string} channelId - Channel ID
   * @returns {Object|null}
   */
  getConversationInfo(channelId) {
    return this.activeConversations.get(channelId) || null;
  }

  /**
   * Returns the current provider name
   * @returns {string}
   */
  getProviderName() {
    return this.provider.getProviderName();
  }
}
