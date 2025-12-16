/**
 * CallInitiator - Class to initiate calls by adding jobs to Redis/BullMQ
 * 
 * This class is responsible for:
 * - Connecting to Redis
 * - Adding jobs to the 'call-queue' queue to initiate calls
 * - Providing a simple interface for testing and integration
 * 
 * Usage:
 *   import CallInitiator from './src/CallInitiator.js';
 *   
 *   const initiator = new CallInitiator();
 *   await initiator.connect();
 *   
 *   await initiator.initiateCall({
 *     phoneNumber: '+5551999999999',
 *     leadId: 'uuid-here',
 *     accountId: 'account-uuid',
 *     customerId: 'customer-uuid',
 *     userId: 'user-uuid',
 *     customPrompt: 'Custom prompt text...'
 *   });
 */

import { Queue } from 'bullmq';
import Redis from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

const REDIS_HOST = process.env.REDIS_HOST || 'redis';
const REDIS_PORT = parseInt(process.env.REDIS_PORT || '6379', 10);

class CallInitiator {
  constructor() {
    this.redis = null;
    this.callQueue = null;
  }

  /**
   * Connect to Redis and initialize queue
   */
  async connect() {
    try {
      console.log('Connecting to Redis...');
      
      this.redis = new Redis({
        host: REDIS_HOST,
        port: REDIS_PORT,
        maxRetriesPerRequest: null
      });

      // Test connection
      const pong = await this.redis.ping();
      console.log('Redis connected:', pong);

      // Create queue
      this.callQueue = new Queue('call-queue', {
        connection: this.redis,
      });

      console.log('BullMQ queue created successfully');
      
      return true;
    } catch (error) {
      console.error('Error connecting to Redis:', error);
      throw error;
    }
  }

  /**
   * Initiate a call by adding a job to the Redis queue
   * 
   * @param {Object} callData - Call data
   * @param {string} callData.phoneNumber - Phone number (required)
   * @param {string} callData.leadId - Lead ID
   * @param {string} callData.accountId - Account ID
   * @param {string} callData.customerId - Customer ID
   * @param {string} callData.userId - Responsible user ID
   * @param {string} callData.opportunityId - Opportunity ID
   * @param {string} callData.customPrompt - Custom prompt for AI
   * @param {string} callData.sdr - SDR name
   * @param {string} callData.closer - Closer name
   * @param {number} callData.priority - Job priority (default: 1)
   * @returns {Promise<Object>} Created job
   */
  async initiateCall(callData) {
    if (!this.callQueue) {
      throw new Error('CallInitiator is not connected. Run connect() first.');
    }

    if (!callData.phoneNumber) {
      throw new Error('phoneNumber is required');
    }

    const jobData = {
      phoneNumber: callData.phoneNumber,
      leadId: callData.leadId || null,
      accountId: callData.accountId || callData.contaId || null,
      customerId: callData.customerId || callData.clienteId || null,
      userId: callData.userId || callData.usuarioId || null,
      opportunityId: callData.opportunityId || callData.oportunidadeId || null,
      customPrompt: callData.customPrompt || null,
      sdr: callData.sdr || null,
      closer: callData.closer || null,
      priority: callData.priority || 1,
      timestamp: new Date().toISOString(),
      testMode: callData.testMode || false
    };

    try {
      const job = await this.callQueue.add('make-call', jobData, {
        removeOnComplete: 10,
        removeOnFail: 2,
        attempts: 1,
        backoff: {
          type: 'exponential',
          delay: 2000,
        }
      });

      console.log(`✓ Call added to queue:`, {
        id: job.id,
        name: job.name,
        phoneNumber: callData.phoneNumber,
        leadId: callData.leadId
      });

      return job;

    } catch (error) {
      console.error('Error adding call to queue:', error);
      throw error;
    }
  }

  /**
   * Initiate multiple calls
   * 
   * @param {Array<Object>} callsData - Array with calls data
   * @returns {Promise<Array<Object>>} Array with created jobs
   */
  async initiateBulkCalls(callsData) {
    if (!Array.isArray(callsData)) {
      throw new Error('callsData must be an array');
    }

    const jobs = [];
    for (const callData of callsData) {
      try {
        const job = await this.initiateCall(callData);
        jobs.push({
          success: true,
          job,
          phoneNumber: callData.phoneNumber
        });
      } catch (error) {
        jobs.push({
          success: false,
          error: error.message,
          phoneNumber: callData.phoneNumber
        });
      }
    }

    console.log(`\n✓ Total calls processed: ${jobs.length}`);
    console.log(`  - Success: ${jobs.filter(j => j.success).length}`);
    console.log(`  - Failures: ${jobs.filter(j => !j.success).length}`);

    return jobs;
  }

  /**
   * Disconnect from Redis
   */
  async disconnect() {
    if (this.redis) {
      await this.redis.quit();
      console.log('Disconnected from Redis');
    }
  }
}

// Direct usage example (if executed as script)
if (import.meta.url === `file://${process.argv[1]}`) {
  (async () => {
    try {
      console.log('=== CallInitiator Test ===\n');

      const initiator = new CallInitiator();
      await initiator.connect();

      // Single call example
      await initiator.initiateCall({
        phoneNumber: '+5551999999999',
        leadId: '79fee183-643a-4b34-a695-c5e5b2682b8b',
        accountId: 'a2b05069-c421-42f9-a352-5695209103db',
        customerId: '5d8bca2f-d66b-4dbe-be81-44cc04e1c70c',
        userId: 'b25df4af-3e92-4b2d-99f3-94cb5add7366',
        customPrompt: `System prompt for AI voice agent...`,
        testMode: true
      });

      console.log('\n✓ Test completed successfully!');
      
      await initiator.disconnect();
      process.exit(0);

    } catch (error) {
      console.error('Error in test:', error);
      process.exit(1);
    }
  })();
}

export default CallInitiator;
