/**
 * AsteriskRedisListener - Main system integrating Asterisk ARI with Redis/BullMQ
 * 
 * This class is responsible for:
 * - Connecting to Asterisk ARI and managing SIP calls
 * - Listening to Redis/BullMQ jobs to process new calls
 * - Integrating RTP, AI, and recording services
 * 
 * Usage:
 *   node src/AsteriskRedisListener.js
 */

import ari from 'ari-client';
import { Worker } from 'bullmq';
import Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';
import dotenv from 'dotenv';
import { config, logger } from './config/config.js';
import { sipMap, extMap, rtpSenders, rtpReceivers, cleanupPromises, sessionMap } from './utils/state.js';
import { startRTPReceiver, getNextRtpPort, releaseRtpPort } from './services/rtp/rtp.js';
import { startOpenAIWebSocket, clearTranscriptions } from './services/openai/openaiAdapter.js';
import { processAsteriskRecording } from './services/recording/recordingService.js';

dotenv.config();

// Redis configuration
const REDIS_HOST = process.env.REDIS_HOST || 'redis';
const REDIS_PORT = process.env.REDIS_PORT || 6379;

// Redis connection for Worker
const redisConnection = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  lazyConnect: true,
  retryDelayOnFailover: 100,
  enableReadyCheck: false,
  maxRetriesPerRequest: null
});

class AsteriskRedisListener {
  constructor() {
    this.ariClient = null;
    this.callWorker = null;
  }

  /**
   * Add ExternalMedia channel to bridge with retry logic
   */
  async addExtToBridge(channel, bridgeId, retries = 5, delay = 500) {
    try {
      const bridge = await this.ariClient.bridges.get({ bridgeId });
      if (!bridge) throw new Error('Bridge not found');
      await bridge.addChannel({ channel: channel.id });
      logger.info(`[ASTERISK] ExternalMedia channel ${channel.id} added to bridge ${bridgeId}`);
    } catch (err) {
      if (retries) {
        logger.info(`[ASTERISK] Retrying to add ExternalMedia channel ${channel.id} to bridge ${bridgeId} (${retries} attempts remaining)`);
        await new Promise(r => setTimeout(r, delay));
        return this.addExtToBridge(channel, bridgeId, retries - 1, delay);
      }
      logger.error(`[ASTERISK] Error adding ExternalMedia channel ${channel.id} to bridge ${bridgeId}: ${err.message}`);
    }
  }

  /**
   * Cleanup channel resources
   */
  async cleanupChannel(channelId) {
    if (cleanupPromises.has(channelId)) {
      await cleanupPromises.get(channelId);
      return;
    }
    if (!sipMap.has(channelId)) {
      return;
    }

    const cleanupPromise = (async () => {
      const channelData = sipMap.get(channelId);
      
      try {
        logger.info(`[ASTERISK] Starting cleanup for channel ${channelId}`);
        
        // 1. Clear call timeout
        if (channelData.callTimeoutId) {
          clearTimeout(channelData.callTimeoutId);
          logger.info(`[ASTERISK] Cleared call timeout for ${channelId}`);
        }

        // 2. Close WebSocket
        if (!channelData.wsClosed && channelData.ws && typeof channelData.ws.close === 'function') {
          logger.info(`[ASTERISK] Closing WebSocket for ${channelId}`);
          channelData.ws.close();
          
          const wsCleanupPromise = new Promise((resolve) => {
            cleanupPromises.set(`ws_${channelId}`, resolve);
            setTimeout(resolve, 2000);
          });
          await wsCleanupPromise;
          logger.info(`[ASTERISK] WebSocket closed for ${channelId}`);
        }

        // 3. End stream handler
        if (channelData.streamHandler) {
          logger.info(`[ASTERISK] Ending stream handler for ${channelId}`);
          channelData.streamHandler.end();
          await new Promise(resolve => setTimeout(resolve, 500));
          logger.info(`[ASTERISK] Stream handler ended for ${channelId}`);
        }

        // 4. Close RTP connections
        if (rtpSenders.has(channelId)) {
          const sender = rtpSenders.get(channelId);
          if (sender.isOpen) {
            logger.info(`[ASTERISK] Closing RTP sender for ${channelId}`);
            await new Promise((resolve) => {
              sender.close(() => {
                logger.info(`[ASTERISK] RTP sender closed for ${channelId}`);
                resolve();
              });
              setTimeout(resolve, 1000);
            });
          }
          rtpSenders.delete(channelId);
        }
        
        if (rtpReceivers.has(channelId)) {
          const receiver = rtpReceivers.get(channelId);
          if (receiver.isOpen) {
            logger.info(`[ASTERISK] Closing RTP receiver for ${channelId}`);
            await new Promise((resolve) => {
              receiver.close(() => {
                logger.info(`[ASTERISK] RTP receiver closed for ${channelId}`);
                releaseRtpPort(channelData.rtpPort);
                resolve();
              });
              setTimeout(resolve, 1000);
            });
          }
          rtpReceivers.delete(channelId);
        }

        // 5. Hangup SIP channels
        if (channelData.localChannelId) {
          try {
            await this.ariClient.channels.get({ channelId: channelData.localChannelId });
            logger.info(`[ASTERISK] Hanging up local channel ${channelData.localChannelId}`);
            await this.ariClient.channels.hangup({ channelId: channelData.localChannelId });
            logger.info(`[ASTERISK] Local channel ${channelData.localChannelId} hung up`);
          } catch (e) {
            if (!e.message.includes('Channel not found') && !e.message.includes('Channel not in Stasis')) {
              logger.error(`[ASTERISK] Error hanging up Local channel ${channelData.localChannelId}: ${e.message}`);
            }
          }
        }
        
        if (channelData.channel && this.ariClient) {
          try {
            await this.ariClient.channels.get({ channelId: channelData.channel.id });
            logger.info(`[ASTERISK] Hanging up SIP channel ${channelData.channel.id}`);
            await channelData.channel.hangup();
            logger.info(`[ASTERISK] SIP channel ${channelData.channel.id} hung up`);
          } catch (e) {
            if (!e.message.includes('Channel not found') && !e.message.includes('Channel not in Stasis')) {
              logger.error(`[ASTERISK] Hangup error for ${channelId}: ${e.message}`);
            }
          }
        }

        // 6. Stop ARI recording
        if (channelData.liveRecording) {
          try {
            await channelData.liveRecording.stop();
            logger.info(`[ARI] Recording finalized: ${channelData.recordingName}`);
            await new Promise(resolve => setTimeout(resolve, 1000));
          } catch (e) {
            if (!e.message.includes('No such recording') && !e.message.includes('Recording not found')) {
              logger.warn(`[ARI] Error stopping recording: ${e.message}`);
            }
          }
        }

        // 7. Destroy bridge
        if (channelData.bridge) {
          try {
            await this.ariClient.bridges.get({ bridgeId: channelData.bridge.id });
            logger.info(`[ASTERISK] Destroying bridge ${channelData.bridge.id}`);
            await channelData.bridge.destroy();
            logger.info(`[ASTERISK] Bridge ${channelData.bridge.id} destroyed`);
          } catch (e) {
            if (!e.message.includes('Bridge not found')) {
              logger.warn(`[ASTERISK] Failed to destroy bridge: ${e.message}`);
            }
          }
        }

        // 8. Process Asterisk native recording
        if (channelData.recordingName) {
          const recordingFilePath = `/var/spool/asterisk/recording/${channelData.recordingName}.wav`;
          await new Promise(resolve => setTimeout(resolve, 2000));
          await processAsteriskRecording(channelId, recordingFilePath);
        }

        // 9. Clear transcriptions
        clearTranscriptions(channelId);

        // 10. Clear session data
        sessionMap.delete(channelId);

      } catch (e) {
        logger.error(`[ASTERISK] Cleanup error for ${channelId}: ${e.message}`);
      } finally {
        // 11. Remove from sipMap last
        sipMap.delete(channelId);
        cleanupPromises.delete(channelId);
        cleanupPromises.delete(`ws_${channelId}`);
      }
    })();
    
    cleanupPromises.set(channelId, cleanupPromise);
    await cleanupPromise;
  }

  /**
   * Sanitize phone number to E.164 format
   */
  sanitizeE164(num) {
    const cleaned = (num || '').toString().trim();
    return cleaned.replace(/[^+\d]/g, '');
  }

  /**
   * Originate a call via Asterisk
   */
  async originateCall(phoneNumber) {
    if (!this.ariClient) {
      throw new Error('ARI not initialized');
    }
    const number = this.sanitizeE164(phoneNumber);
    
    // For Brazilian numbers, remove +55 if present and add 0 if needed
    let dialNumber = number;
    if (number.startsWith('+55')) {
      dialNumber = number.substring(3);
    }
    if (dialNumber.startsWith('55') && !dialNumber.startsWith('555')) {
      dialNumber = dialNumber.substring(2);
    }
    if (!dialNumber.startsWith('0') && dialNumber.length >= 10) {
      dialNumber = '0' + dialNumber;
    }
    
    const endpoint = `PJSIP/${dialNumber}@zadarma`;
    const params = {
      endpoint,
      app: config.ARI_APP,
      appArgs: '',
      callerId: phoneNumber,
      timeout: 30
    };
    logger.info(`[ASTERISK] Requesting originate to ${endpoint} (original number: ${phoneNumber})`);
    const channel = await this.ariClient.channels.originate(params);
    logger.info(`[ASTERISK] Originate created: channel ${channel.id} for ${endpoint}`);

    return channel.id;
  }

  /**
   * Initialize Asterisk ARI client
   */
  async initializeARI() {
    try {
      this.ariClient = await ari.connect(config.ARI_URL, config.ARI_USER, config.ARI_PASS);
      logger.info(`[ASTERISK] Connected to ARI at ${config.ARI_URL}`);
      await this.ariClient.start(config.ARI_APP);
      logger.info(`[ASTERISK] ARI application "${config.ARI_APP}" started`);

      // Handler for new channel entering Stasis
      this.ariClient.on('StasisStart', async (evt, channel) => {
        if (!channel.name || (!channel.name.startsWith('Local/') && !channel.name.startsWith('UnicastRTP'))) {
          logger.info(`[ASTERISK] SIP channel started: ${channel.id}`);
        }
        
        if (channel.name && channel.name.startsWith('Local/')) {
          return;
        }
        
        if (channel.name && channel.name.startsWith('UnicastRTP')) {
          let mapping = extMap.get(channel.id);
          let attempts = 0;
          const maxAttempts = 10;
          while (!mapping && attempts < maxAttempts) {
            await new Promise(resolve => setTimeout(resolve, 50));
            mapping = extMap.get(channel.id);
            attempts++;
          }
          if (mapping) {
            await this.addExtToBridge(channel, mapping.bridgeId);
            logger.info(`[ASTERISK] Bridge ${mapping.bridgeId} ready for audio routing, external channel ${channel.id} active`);
          } else {
            logger.error(`[ASTERISK] No mapping found for ExternalMedia channel ${channel.id} after ${maxAttempts} attempts`);
          }
          return;
        }
        
        try {
          const bridgeId = `${channel.id}_bridge`;
          const bridge = await this.ariClient.bridges.create({ type: 'mixing', bridgeId });
          await bridge.addChannel({ channel: channel.id });
          await channel.answer();
          logger.info(`[ASTERISK] Channel ${channel.id} answered, bridge ${bridgeId} created`);

          // Start ARI recording on bridge
          const uniqueid = channel.id.split('.')[0];
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
          const recordingName = `call_${uniqueid}_${timestamp}`;
          let liveRecording = null;
          try {
            liveRecording = await bridge.record({
              name: recordingName,
              format: 'wav',
              maxDurationSeconds: 3600,
              maxSilenceSeconds: 0,
              ifExists: 'overwrite',
              beep: false,
              terminateOn: 'none'
            });
            logger.info(`[ARI] Recording started: ${liveRecording.name}`);
          } catch (e) {
            logger.error(`[ARI] Error starting recording: ${e.message}`);
          }

          const port = getNextRtpPort();
          await startRTPReceiver(channel.id, port);
          
          const extParams = {
            app: config.ARI_APP,
            external_host: `${config.RTP_EXTERNAL_HOST || '127.0.0.1'}:${port}`,
            format: 'ulaw',
            transport: 'udp',
            encapsulation: 'rtp',
            connection_type: 'client',
            direction: 'both'
          };
          
          sipMap.set(channel.id, { 
            bridgeId, 
            channelId: channel.id, 
            bridge, 
            channel, 
            rtpPort: port, 
            wsClosed: false,
            recordingName: liveRecording ? liveRecording.name : null,
            liveRecording: liveRecording
          });
          
          logger.info(`[ASTERISK] Creating ExternalMedia channel with params:`, extParams);
          const extChannel = await this.ariClient.channels.externalMedia(extParams);
          logger.info(`[ASTERISK] ExternalMedia channel created: ${extChannel.id}`);
          
          logger.info(`[ASTERISK] Adding ExternalMedia channel ${extChannel.id} to bridge ${bridgeId}`);
          await bridge.addChannel({ channel: extChannel.id });
          logger.info(`[ASTERISK] ExternalMedia channel ${extChannel.id} added to bridge successfully`);
          
          extMap.set(extChannel.id, { bridgeId, channelId: channel.id });

          // Set call duration limit if configured
          if (config.CALL_DURATION_LIMIT_SECONDS > 0) {
            const channelData = sipMap.get(channel.id);
            channelData.callTimeoutId = setTimeout(async () => {
              logger.info(`[ASTERISK] Call duration limit of ${config.CALL_DURATION_LIMIT_SECONDS} seconds reached for channel ${channel.id}, hanging up`);
              try {
                await this.ariClient.channels.hangup({ channelId: channel.id });
                logger.info(`[ASTERISK] Channel ${channel.id} hung up due to duration limit`);
              } catch (e) {
                logger.error(`[ASTERISK] Error hanging up channel ${channel.id} due to duration limit: ${e.message}`);
              }
            }, config.CALL_DURATION_LIMIT_SECONDS * 1000);
            sipMap.set(channel.id, channelData);
          }

          // Start AI service WebSocket
          logger.info(`[ASTERISK] Starting AI WebSocket for channel ${channel.id}`);
          await startOpenAIWebSocket(channel.id);
          logger.info(`[ASTERISK] AI WebSocket started successfully for channel ${channel.id}`);
          
          // Update session status to 'active'
          const session = sessionMap.get(channel.id);
          if (session) {
            session.status = 'active';
            session.connectedTime = new Date();
            sessionMap.set(channel.id, session);
            logger.info(`[ASTERISK] Session status updated to 'active' for channel ${channel.id}`);
          }
        } catch (e) {
          logger.error(`[ASTERISK] Error in SIP channel ${channel.id}: ${e.message}`);
          await this.cleanupChannel(channel.id);
        }
      });

      // Handler for channel leaving Stasis (call end)
      this.ariClient.on('StasisEnd', async (evt, channel) => {
        if (!channel.name || (!channel.name.startsWith('Local/') && !channel.name.startsWith('UnicastRTP'))) {
          logger.info(`[ASTERISK] SIP channel ended: ${channel.id}`);
        }
        
        if (channel.name && channel.name.startsWith('UnicastRTP')) {
          extMap.delete(channel.id);
        } else if (channel.name && channel.name.startsWith('Local/')) {
          // Skip local channels
        } else {
          try {
            await this.ariClient.channels.get({ channelId: channel.id });
          } catch (e) {
            if (e.message.includes('Channel not found')) {
              logger.info(`[ASTERISK] Channel ${channel.id} not found, starting cleanup`);
              
              // Update session status to 'ended'
              const session = sessionMap.get(channel.id);
              if (session) {
                session.status = 'ended';
                session.endTime = new Date();
                sessionMap.set(channel.id, session);
                logger.info(`[ASTERISK] Session status updated to 'ended' for channel ${channel.id}`);
              }
              
              const channelData = sipMap.get(channel.id);
              if (channelData && channelData.ws && !channelData.wsClosed && typeof channelData.ws.close === 'function') {
                logger.info(`[ASTERISK] Closing WebSocket for channel ${channel.id}`);
                channelData.ws.close();
                await new Promise(resolve => setTimeout(resolve, 500));
              }
              await this.cleanupChannel(channel.id);
            } else {
              logger.error(`[ASTERISK] Error checking channel ${channel.id} state: ${e.message}`);
            }
          }
        }
      });

      this.ariClient.on('error', (err) => logger.error(`[ASTERISK] ARI client error: ${err.message}`));
      this.ariClient.on('close', () => logger.info('[ASTERISK] ARI WebSocket connection closed'));

    } catch (err) {
      logger.error(`[ASTERISK] ARI connection error: ${err.message}`);
      throw err;
    }
  }

  /**
   * Wait for Asterisk to be available
   */
  async waitForAsterisk(maxRetries = 30, delayMs = 2000) {
    for (let i = 0; i < maxRetries; i++) {
      try {
        await this.initializeARI();
        logger.info('[APP] Connected to Asterisk ARI');
        return;
      } catch (error) {
        if (i === maxRetries - 1) {
          throw error;
        }
        logger.info(`[APP] Waiting for Asterisk... (attempt ${i + 1}/${maxRetries})`);
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }
  }

  /**
   * Initialize BullMQ Worker to process calls
   */
  initializeWorker() {
    this.callWorker = new Worker('call-queue', async (job) => {
      const {
        phoneNumber,
        customPrompt,
        priority = 1,
        contaId,
        accountId,
        clienteId,
        customerId,
        leadId,
        usuarioId,
        userId,
        oportunidadeId,
        opportunityId,
        sdr,
        closer
      } = job.data;
      
      const resolvedAccountId = accountId || contaId;
      const resolvedCustomerId = customerId || clienteId;
      const resolvedUserId = userId || usuarioId;
      const resolvedOpportunityId = opportunityId || oportunidadeId;
      const uuid = uuidv4();

      // Create session
      const session = {
        uuid,
        phoneNumber,
        customPrompt: customPrompt || config.SYSTEM_PROMPT,
        startTime: new Date(),
        status: 'initiating',
        jobId: job.id,
        accountId: resolvedAccountId || null,
        contaId: resolvedAccountId || null,
        conta_id: resolvedAccountId || null,
        customerId: resolvedCustomerId || null,
        clienteId: resolvedCustomerId || null,
        cliente_id: resolvedCustomerId || null,
        leadId: leadId || null,
        lead_id: leadId || null,
        userId: resolvedUserId || null,
        usuarioId: resolvedUserId || null,
        usuario_id: resolvedUserId || null,
        opportunityId: resolvedOpportunityId || null,
        oportunidadeId: resolvedOpportunityId || null,
        oportunidade_id: resolvedOpportunityId || null,
        sdr: sdr || null,
        closer: closer || null
      };

      sessionMap.set(uuid, session);

      try {
        // Originate call
        const channelId = await this.originateCall(phoneNumber);
        
        // Update session with created channel
        session.status = 'calling';
        session.channelId = channelId;
        
        // Remove from temporary key (UUID) and add with channelId
        sessionMap.delete(uuid);
        sessionMap.set(channelId, session);

        // Timeout for cleanup if it doesn't connect in 60s
        setTimeout(async () => {
          const currentSession = sessionMap.get(channelId);
          if (currentSession && currentSession.status === 'calling') {
            logger.warn(`Call timeout for ${channelId} - no answer after 60s`);
            sessionMap.delete(channelId);
          }
        }, 60000);

        return `Call ${uuid} originated successfully to ${phoneNumber}`;

      } catch (error) {
        logger.error(`Error originating call for ${uuid}: ${error.message}`);
        session.status = 'failed';
        session.error = error.message;
        
        if (sessionMap.has(uuid)) {
          sessionMap.set(uuid, session);
        } else if (session.channelId && sessionMap.has(session.channelId)) {
          sessionMap.set(session.channelId, session);
        }
        
        throw error;
      }
    }, {
      connection: redisConnection,
      concurrency: 5,
      limiter: {
        max: 20,
        duration: 1000,
        bounceBack: true
      },
      removeOnComplete: 100,
      removeOnFail: 50,
      backoff: {
        type: 'exponential',
        delay: 2000
      }
    });

    // Event listeners for Worker
    this.callWorker.on('failed', async (job, err) => {
      logger.error(`Job ${job.id} failed: ${err.message}`);
    });

    logger.info('[APP] BullMQ Worker initialized and listening for jobs');
  }

  /**
   * Initialize the complete system
   */
  async start() {
    try {
      logger.info('[APP] Starting Asterisk Redis Listener');
      
      // Connect to Redis
      try {
        if (redisConnection.status !== 'ready' && redisConnection.status !== 'connecting') {
          await redisConnection.connect();
        }
        logger.info('[APP] Connected to Redis');
      } catch (error) {
        if (!error.message.includes('already connecting/connected')) {
          throw error;
        }
      }
      
      // Wait for Asterisk to be available
      await this.waitForAsterisk();
      
      // Initialize BullMQ Worker
      this.initializeWorker();
      
      logger.info('[APP] Asterisk Redis Listener started successfully');

    } catch (e) {
      logger.error(`[APP] Startup error: ${e.message}`);
      process.exit(1);
    }
  }

  /**
   * Stop the system gracefully
   */
  async stop() {
    logger.info('[APP] Shutting down Asterisk Redis Listener...');
    
    // Clean up all channels
    const channelsToClean = [...sipMap.keys()];
    const cleanupTasks = channelsToClean.map(id => this.cleanupChannel(id));
    await Promise.all([...cleanupPromises.values(), ...cleanupTasks]);
    
    // Clear maps
    sipMap.clear();
    extMap.clear();
    sessionMap.clear();
    cleanupPromises.clear();
    
    // Stop ARI
    if (this.ariClient) {
      try {
        await this.ariClient.stop();
        logger.info('[APP] ARI client stopped');
      } catch (e) {
        logger.error(`[APP] Error stopping ARI client: ${e.message}`);
      }
    }
    
    // Stop Worker
    if (this.callWorker) {
      await this.callWorker.close();
      logger.info('[APP] Worker closed');
    }
    
    // Close Redis
    await redisConnection.quit();
    logger.info('[APP] Redis connection closed');
    
    logger.info('[APP] Asterisk Redis Listener stopped');
  }
}

// Instantiate and start the listener
const listener = new AsteriskRedisListener();

// Handlers for graceful shutdown
process.on('SIGINT', async () => {
  await listener.stop();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await listener.stop();
  process.exit(0);
});

// Start the system
listener.start();

export default AsteriskRedisListener;

