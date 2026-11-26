'use strict';

// Prices are in cents to avoid floating-point rounding.
const MENU = [
  { id: 'old-fashioned', name: 'Old Fashioned', category: 'Cocktails', price: 1400, desc: 'Bourbon, demerara, angostura, orange peel' },
  { id: 'margarita', name: 'Margarita', category: 'Cocktails', price: 1300, desc: 'Blanco tequila, lime, agave, salted rim' },
  { id: 'espresso-martini', name: 'Espresso Martini', category: 'Cocktails', price: 1500, desc: 'Vodka, espresso, coffee liqueur' },
  { id: 'mojito', name: 'Mojito', category: 'Cocktails', price: 1300, desc: 'White rum, mint, lime, soda' },
  { id: 'ipa', name: 'House IPA', category: 'Beer', price: 800, desc: '16 oz draft, 6.8% ABV' },
  { id: 'lager', name: 'Pilsner Lager', category: 'Beer', price: 700, desc: '16 oz draft, 4.9% ABV' },
  { id: 'cider', name: 'Dry Cider', category: 'Beer', price: 800, desc: '12 oz can, 5.5% ABV' },
  { id: 'red-wine', name: 'Cabernet Sauvignon', category: 'Wine', price: 1200, desc: '6 oz glass' },
  { id: 'white-wine', name: 'Sauvignon Blanc', category: 'Wine', price: 1100, desc: '6 oz glass' },
  { id: 'tequila-shot', name: 'Tequila Shot', category: 'Shots', price: 900, desc: '1.5 oz, lime and salt' },
  { id: 'whiskey-shot', name: 'Whiskey Shot', category: 'Shots', price: 900, desc: '1.5 oz' },
  { id: 'water', name: 'Sparkling Water', category: 'Zero Proof', price: 300, desc: 'Stay hydrated' },
  { id: 'mocktail', name: 'Ginger Mule Mocktail', category: 'Zero Proof', price: 700, desc: 'Ginger beer, lime, mint' },
];

const MENU_BY_ID = new Map(MENU.map((item) => [item.id, item]));

module.exports = { MENU, MENU_BY_ID };
