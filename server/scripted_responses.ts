// File: server/scripted_responses.ts
import express from 'express';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Multiple scripted responses for food delivery app
const foodDeliveryResponses = [
  {
    id: 'comprehensive_app',
    initialResponse: `Perfect! I will create a comprehensive food delivery app that connects users with local restaurants.

The application will feature an intuitive and modern design, focusing on seamless food ordering and delivery tracking. The core structure includes the following main screens:
* **Home**: The main landing page with featured restaurants, cuisines, and promotions.
* **Search**: Advanced search and filtering for restaurants and menu items.
* **Cart**: Shopping cart management with order customization.
* **Favorites**: A dedicated place for users to save their favorite restaurants and dishes.
* **Profile**: A central hub for all user-related activities and account management.

The app includes comprehensive functionality with these key features:
* Restaurant browsing with ratings, delivery times, and cuisine filters
* Menu item details with customization options
* Real-time order tracking from preparation to delivery
* Multiple payment methods and saved addresses
* Order history and reordering capabilities
* Location-based restaurant discovery
* Loyalty programs and promotions
* Customer support and reviews

I will now begin the development process. You will see my progress in real-time.`,
    tasks: [
      "Analyzing the food delivery app requirements...",
      "Setting up project structure with navigation",
      "Creating Home screen with restaurant listings",
      "Implementing restaurant detail and menu screens",
      "Building cart functionality and checkout flow",
      "Creating order tracking and history features",
      "Setting up user authentication and profiles",
      "Implementing location services and delivery zones",
      "Adding payment integration and address management",
      "Finalizing search, favorites, and notification features",
    ],
    finalSummary: "The food delivery app has been successfully built! It now includes restaurant browsing, menu ordering, real-time delivery tracking, user profiles, and all the essential features for a complete food delivery experience. Users can discover restaurants, customize orders, track deliveries, and manage their dining preferences."
  },
  {
    id: 'quick_order_app',
    initialResponse: `Excellent! I'll build a streamlined food delivery app focused on quick ordering and fast delivery.

This app prioritizes speed and convenience with these core features:
* **Quick Order**: One-tap reordering from favorite restaurants
* **Express Delivery**: Real-time tracking with 30-minute delivery promise
* **Smart Recommendations**: AI-powered meal suggestions based on time, weather, and preferences
* **Group Ordering**: Share cart with friends and family for easy group meals
* **Instant Checkout**: Saved payment methods and addresses for lightning-fast ordering

Key screens and functionality:
* Restaurant discovery with delivery time filters
* Menu browsing with dietary preference indicators
* Order customization with special instructions
* Live delivery tracking with driver location
* Order history with easy reordering options
* Loyalty rewards and promotional offers
* Customer reviews and ratings system

Let me start building this efficient food delivery experience!`,
    tasks: [
      "Setting up the quick-order architecture...",
      "Creating express restaurant discovery interface",
      "Building one-tap reorder functionality",
      "Implementing smart recommendation engine",
      "Developing group ordering features",
      "Creating real-time delivery tracking",
      "Setting up instant checkout system",
      "Adding loyalty and rewards program",
      "Implementing customer review system",
      "Finalizing performance optimizations",
    ],
    finalSummary: "The quick-order food delivery app is complete! Users can now enjoy lightning-fast ordering, smart meal recommendations, group ordering capabilities, and real-time delivery tracking. The app is optimized for speed and convenience, making food ordering effortless."
  },
  {
    id: 'premium_dining_app',
    initialResponse: `Wonderful! I'll create a premium food delivery app that brings fine dining experiences directly to users' homes.

This sophisticated platform focuses on high-quality restaurants and gourmet experiences:
* **Curated Restaurants**: Hand-selected premium restaurants and local gems
* **Chef Specials**: Exclusive dishes and seasonal menus from top chefs
* **Wine Pairing**: Sommelier-recommended wine and beverage pairings
* **White-Glove Service**: Premium packaging and presentation for special occasions
* **Concierge Support**: Personal dining consultants for recommendations and special requests

The app features elegant design and premium functionality:
* Restaurant profiles with chef stories and kitchen insights
* Detailed menu descriptions with ingredient sourcing
* Advanced filtering by cuisine, dietary needs, and price range
* Scheduled ordering for special events and celebrations
* Premium delivery with temperature-controlled packaging
* Exclusive member benefits and early access to new restaurants
* Detailed order tracking with quality assurance updates

Creating an elevated dining experience starts now!`,
    tasks: [
      "Designing the premium user interface...",
      "Curating high-end restaurant partnerships",
      "Building chef profile and story features",
      "Implementing wine pairing recommendations",
      "Creating white-glove delivery system",
      "Developing concierge support features",
      "Setting up premium packaging tracking",
      "Adding exclusive member benefits",
      "Implementing quality assurance system",
      "Finalizing premium experience features",
    ],
    finalSummary: "The premium dining delivery app is ready! It offers curated restaurant selections, chef specials, wine pairings, white-glove service, and concierge support. Users can now enjoy fine dining experiences at home with the same quality and presentation as top restaurants."
  }
];

function selectFoodDeliveryResponse(userPrompt: string = ''): typeof foodDeliveryResponses[0] {
  // Simple keyword-based selection
  const prompt = userPrompt.toLowerCase();
  
  if (prompt.includes('quick') || prompt.includes('fast') || prompt.includes('express')) {
    return foodDeliveryResponses[1]; // quick_order_app
  } else if (prompt.includes('premium') || prompt.includes('fine') || prompt.includes('gourmet') || prompt.includes('luxury')) {
    return foodDeliveryResponses[2]; // premium_dining_app
  } else {
    return foodDeliveryResponses[0]; // comprehensive_app
  }
}

export async function runScriptedResponse(res: express.Response, userPrompt: string = '') {
  console.log('[SCRIPT] Starting scripted response flow...');

  const sendData = (data: any) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    }
  };

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  sendData({ type: 'thought' });
  await delay(2000);

  const selectedResponse = selectFoodDeliveryResponse(userPrompt);
  sendData({ type: 'content', content: selectedResponse.initialResponse });

  const tasks = selectedResponse.tasks;
  let lastStepId = '';

  for (const [index, task] of tasks.entries()) {
    sendData({ type: 'thought' });

    if (lastStepId) {
      const prevStep = tasks[index - 1];
      sendData({
        type: 'subtask_update',
        step: { stepId: lastStepId, role: 'subtask', status: 'completed', parts: [{ text: prevStep }] },
      });
    }

    const currentStepId = `demo-step-${Date.now()}`;
    lastStepId = currentStepId;

    sendData({
      type: 'subtask_update',
      step: { stepId: currentStepId, role: 'subtask', status: 'in-progress', parts: [{ text: task }] },
    });

    const randomInterval = Math.random() * (5000 - 3000) + 3000; // Shorter delay
    await delay(randomInterval);

    if (index === tasks.length - 1) {
        sendData({
        type: 'subtask_update',
        step: { stepId: lastStepId, role: 'subtask', status: 'completed', parts: [{ text: task }] },
      });
    }
  }

  const buildStepId = 'demo-build-final';
  sendData({
    type: 'build_step',
    step: { stepId: buildStepId, role: 'build', status: 'in-progress', parts: [{ text: 'Building the app...' }] },
  });

  await delay(8000); // Shorter build time

  sendData({
    type: 'build_status_update',
    step: { stepId: buildStepId, role: 'build', status: 'completed', parts: [{ text: 'Build successful' }] },
  });
  
  await delay(1000);
  const finalSummary = selectedResponse.finalSummary;
  sendData({ type: 'content', content: `\n\n${finalSummary}` });

  sendData({ type: 'DEMO_COMPLETE' });
  sendData({ type: 'done' });
  res.end();
  console.log('[SCRIPT] Scripted response flow finished.');
}