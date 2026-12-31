import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { watchPage } from './lib/pagelog';

watchPage();

export default mount(App, { target: document.getElementById('app')! });
