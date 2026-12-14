/* Prevent only the legacy bottom-edge news gesture; native scrolling is not cancelled. */
(function(){'use strict';if(!/(?:markets|trading)\.html$/i.test(location.pathname))return;
window.addEventListener('touchstart',function(e){if(e.touches?.length!==1)return;if(e.touches[0].clientY<innerHeight-110)return;const target=e.target;if(target?.closest?.('input,textarea,select,canvas,[contenteditable="true"],[data-noswipe]'))return;e.stopImmediatePropagation();},{capture:true,passive:true});
})();
