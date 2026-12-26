import { createUser, login } from '../src/store.js';
const email='demo@twiggy.local', password='TwiggyDemo2026!';
try {
  createUser({email,password,name:'Demo diner',profile:{diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:800}});
  console.log('Demo account created:',email);
} catch(e) {
  if(e.status!==409) throw e;
  login(email,password);
  console.log('Demo account already exists:',email);
}
