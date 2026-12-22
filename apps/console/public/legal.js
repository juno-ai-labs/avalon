// The legal pages follow the theme chosen in the console.
const choice = localStorage.getItem("rally_theme") ?? "system";
document.documentElement.style.colorScheme = choice === "system" ? "" : choice;
