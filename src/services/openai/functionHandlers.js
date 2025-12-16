/**
 * Handlers for AI function calls
 * Centralizes all function-processing logic
 */
import { logger } from '../../config/config.js';
import { sipMap, sessionMap } from '../../utils/state.js';
import WebSocket from 'ws';

/**
 * Main handler for function calls
 */
export async function handleFunctionCall(functionCall, channelId, ws) {
  try {
    logger.info(`[FUNCTION_CALL] Handling function call for channel ${channelId}: ${functionCall.name}`);
    
    const sessionData = await getSessionFromChannelId(channelId);
    if (!sessionData) {
      logger.error(`[FUNCTION_CALL] No session found for channel ${channelId}`);
      return;
    }

    const { name, arguments: args } = functionCall;
    logger.info(`[FUNCTION_CALL] Function: ${name}, Arguments: ${JSON.stringify(args)}`);

    const channelData = sipMap.get(channelId);
    let finalArgs = args;
    if ((!args || args === "" || args === "{}") && channelData.functionCallArguments) {
      finalArgs = channelData.functionCallArguments;
      logger.info(`[FUNCTION_CALL] Using accumulated arguments for ${channelId}: ${finalArgs}`);
    }
    
    logger.info(`[FUNCTION_CALL] Function: ${name}, Final Arguments: ${JSON.stringify(finalArgs)}`);

    switch (name) {
      case 'check_available_times':
        await handleCheckAvailableTimes(functionCall, channelId, ws);
        break;
      case 'schedule_appointment':
        await handleScheduleAppointment(functionCall, channelId, ws, finalArgs, sessionData);
        break;
      case 'schedule_callback':
        await handleScheduleCallback(functionCall, channelId, ws, finalArgs, sessionData);
        break;
      default:
        logger.warn(`[FUNCTION_CALL] Unknown function: ${name}`);
        await sendFunctionError(ws, functionCall, `Unknown function: ${name}`);
    }
  } catch (error) {
    logger.error(`[FUNCTION_CALL] Error handling function call for channel ${channelId}: ${error.message}`);
    await sendFunctionError(ws, functionCall, error.message);
  }
}

/**
 * Handler to check available times
 */
async function handleCheckAvailableTimes(functionCall, channelId, ws) {
  logger.info(`[FUNCTION_CALL] Checking available times for channel ${channelId}`);
  
  const result = await checkAvailableTimes();

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: "conversation.item.create",
      item: { 
        type: "function_call_output",
        call_id: functionCall.call_id,
        output: JSON.stringify(result)
      } 
    }));
    logger.info(`[FUNCTION_CALL] Result sent for ${channelId}: ${JSON.stringify(result)}`);
    
    ws.send(JSON.stringify({ type: 'response.create' }));
  } else {
    logger.warn(`[FUNCTION_CALL] Cannot send result for ${channelId}: WebSocket not open`);
  }
}

/**
 * Handler to schedule a meeting
 */
async function handleScheduleAppointment(functionCall, channelId, ws, finalArgs, sessionData) {
  if (!finalArgs || finalArgs === "" || finalArgs === "{}" || (typeof finalArgs === 'object' && Object.keys(finalArgs).length === 0)) {
    logger.warn(`[FUNCTION_CALL] Empty arguments for ${channelId}, waiting...`);
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    const updatedChannelData = sipMap.get(channelId);
    if (updatedChannelData.functionCallArguments) {
      finalArgs = updatedChannelData.functionCallArguments;
      logger.info(`[FUNCTION_CALL] Arguments received after wait for ${channelId}: ${finalArgs}`);
    }
  }
  
  let appointmentData;
  if (typeof finalArgs === 'string') {
    appointmentData = JSON.parse(finalArgs);
  } else if (typeof finalArgs === 'object') {
    appointmentData = finalArgs;
  }
  
  logger.info(`[FUNCTION_CALL] Scheduling appointment for channel ${channelId}:`, appointmentData);
    
  const channelData = sipMap.get(channelId);
  channelData.functionCallArguments = null;
  sipMap.set(channelId, channelData);

  const result = await scheduleAppointment(appointmentData, sessionData.phoneNumber, sessionData.uuid, channelId);

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: functionCall.call_id,
        output: JSON.stringify(result)
      }
    }));
    logger.info(`[FUNCTION_CALL] Result sent for ${channelId}: ${JSON.stringify(result)}`);
  }

  sessionData.status = 'appointment_scheduled';
  sessionMap.set(channelId, sessionData);

  logger.info(`[FUNCTION_CALL] Appointment scheduled successfully for channel ${channelId}: ${result.appointmentId}`);
  
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'response.create' }));
  }
}

/**
 * Handler to schedule a callback
 */
async function handleScheduleCallback(functionCall, channelId, ws, finalArgs, sessionData) {
  if (!finalArgs || finalArgs === "" || finalArgs === "{}" || (typeof finalArgs === 'object' && Object.keys(finalArgs).length === 0)) {
    logger.warn(`[FUNCTION_CALL] Empty arguments for ${channelId}, waiting...`);
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    const updatedChannelData = sipMap.get(channelId);
    if (updatedChannelData.functionCallArguments) {
      finalArgs = updatedChannelData.functionCallArguments;
      logger.info(`[FUNCTION_CALL] Arguments received after wait for ${channelId}: ${finalArgs}`);
    }
  }
  
  let callbackData;
  if (typeof finalArgs === 'string') {
    callbackData = JSON.parse(finalArgs);
  } else if (typeof finalArgs === 'object') {
    callbackData = finalArgs;
  }
  
  logger.info(`[FUNCTION_CALL] Scheduling callback for channel ${channelId}:`, callbackData);
  
  const channelData = sipMap.get(channelId);
  channelData.functionCallArguments = null;
  sipMap.set(channelId, channelData);

  const result = await scheduleCallback(callbackData, sessionData.uuid, channelId);

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: "conversation.item.create",
      item: {
        type: 'function_call_output',
        call_id: functionCall.call_id,
        output: JSON.stringify(result)
      }
    }));
    logger.info(`[FUNCTION_CALL] Result sent for ${channelId}: ${JSON.stringify(result)}`);
  }

  sessionData.status = 'callback_scheduled';
  sessionMap.set(channelId, sessionData);

  logger.info(`[FUNCTION_CALL] Callback scheduled successfully for channel ${channelId}: ${result.callbackId}`);
  
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'response.create' }));
  }
}

/**
 * Send an error back to the AI
 */
async function sendFunctionError(ws, functionCall, errorMessage) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: functionCall.call_id,
        output: JSON.stringify({
          error: true,
          message: `Error processing function. ${errorMessage}`
        })
      }
    }));
  }
}

/**
 * Helper functions (kept from the original code)
 */
async function getSessionFromChannelId(channelId) {
  try {
    const session = sessionMap.get(channelId);
    if (session) {
      logger.info(`Found session for channel ${channelId}: ${session.uuid}`);
      return session;
    }
    logger.warn(`No session found for channel ${channelId}`);
    return null;
  } catch (error) {
    logger.error(`Error getting session for channel ${channelId}: ${error.message}`);
    return null;
  }
}

async function checkAvailableTimes() {
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const todayStr = today.toISOString().split('T')[0];
    const tomorrowStr = tomorrow.toISOString().split('T')[0];
    const availableTimes = [    
      { date: todayStr, time: '19:00', available: true },
      { date: todayStr, time: '20:00', available: true },
      { date: todayStr, time: '22:00', available: true },      
      { date: tomorrowStr, time: '09:00', available: true },
      { date: tomorrowStr, time: '15:00', available: true },
      { date: tomorrowStr, time: '16:00', available: true }
    ];
    const available = availableTimes.filter(slot => slot.available);
    return {
      success: true,
      availableTimes: available,
      message: `The two best options are: ${available[0].date} at ${available[0].time} and ${available[1].date} at ${available[1].time}. Would you like to schedule one of these times`
    };
  } catch (error) {
    logger.error(`Error checking available times: ${error.message}`);
    return {
      success: false,
      message: 'Error checking available times. Please try again.'
    };
  }
}

async function scheduleAppointment(data, phoneNumber, uuid, channelId) {
  try {
    logger.info(`[FUNCTION_CALL] Scheduling appointment for channel ${channelId}:`, data);
    await new Promise(resolve => setTimeout(resolve, 100));
    return {
      success: true,
      appointmentId: `apt-${uuid}-${Date.now()}`,
      scheduledFor: data.date,
      time: data.time,
      email: data.email,
      phoneNumber,
      message: `Appointment scheduled successfully for ${data.date} at ${data.time}! I've sent the details to ${data.email}.`
    };
  } catch (error) {
    logger.error(`Error scheduling appointment: ${error.message}`);
    return {
      success: false,
      message: 'Error scheduling appointment. Please try again.'
    };
  }
}

async function scheduleCallback(data, uuid, channelId) {
  try {
    logger.info(`[FUNCTION_CALL] Scheduling callback for channel ${channelId}:`, data);
    await new Promise(resolve => setTimeout(resolve, 100));
    return {
      success: true,
      callbackId: `cb-${uuid}-${Date.now()}`,
      scheduledFor: data.date,
      time: data.time,
      phone: data.phone,
      email: data.email,
      message: `Callback scheduled for ${data.date} at ${data.time}. We will call ${data.phone} and send reminders to ${data.email}.`
    };
  } catch (error) {
    logger.error(`Error scheduling callback: ${error.message}`);
    return {
      success: false,
      message: 'Error scheduling callback. Please try again.'
    };
  }
}
