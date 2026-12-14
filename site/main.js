const tabList = document.querySelector('[role="tablist"]')
const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'))
const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')))

function selectTab(index) {
  tabs.forEach((tab, position) => {
    const active = position === index
    tab.setAttribute('aria-selected', String(active))
    tab.tabIndex = active ? 0 : -1
    panels[position].hidden = !active
  })
}

tabs.forEach((tab, index) => {
  const panel = panels[index]
  panel.setAttribute('role', 'tabpanel')
  panel.setAttribute('aria-labelledby', tab.id)
  panel.tabIndex = 0
  tab.addEventListener('click', () => selectTab(index))
  tab.addEventListener('keydown', event => {
    let next
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabs.length; break
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    event.preventDefault()
    selectTab(next)
    tabs[next].focus()
  })
})
selectTab(0)
tabList.hidden = false

const compare = document.querySelector('.compare')
const slider = compare.querySelector('input')
function updateSplit() {
  compare.style.setProperty('--split', slider.value + '%')
}
slider.addEventListener('input', updateSplit)
updateSplit()
compare.classList.add('interactive')
slider.hidden = false
compare.querySelector('.divider').hidden = false
document.getElementById('hint').hidden = false

const copy = document.getElementById('copy')
const feedback = document.querySelector('output[for="copy"]')
copy.hidden = false
copy.addEventListener('click', async () => {
  const address = document.querySelector('meta[property="og:url"]').content
  try {
    await navigator.clipboard.writeText(address)
    feedback.textContent = '주소를 복사했어요.'
  } catch {
    feedback.textContent = '자동 복사가 안 돼요. 주소를 길게 눌러 복사하세요. ' + address
  }
})

const video = document.getElementById('video')
for (const link of document.querySelectorAll('a[href="#video"]')) {
  link.addEventListener('click', () => { video.open = true })
}
function showVideoAnswer() {
  if (location.hash === '#video') video.open = true
}
window.addEventListener('hashchange', showVideoAnswer)
showVideoAnswer()
